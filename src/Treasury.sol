// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {IERC20Metadata} from "@openzeppelin/contracts/token/ERC20/extensions/IERC20Metadata.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";
import {AggregatorV3Interface} from "@chainlink/contracts/src/v0.8/shared/interfaces/AggregatorV3Interface.sol";

interface IUniswapV3SwapRouter {
    struct ExactInputSingleParams {
        address tokenIn;
        address tokenOut;
        uint24 fee;
        address recipient;
        uint256 deadline;
        uint256 amountIn;
        uint256 amountOutMinimum;
        uint160 sqrtPriceLimitX96;
    }

    function exactInputSingle(
        ExactInputSingleParams calldata params
    ) external returns (uint256 amountOut);
}

interface IUniswapV3QuoterV2 {
    struct QuoteExactInputSingleParams {
        address tokenIn;
        address tokenOut;
        uint256 amountIn;
        uint24 fee;
        uint160 sqrtPriceLimitX96;
    }

    function quoteExactInputSingle(
        QuoteExactInputSingleParams memory params
    )
        external
        returns (
            uint256 amountOut,
            uint160 sqrtPriceX96After,
            uint32 initializedTicksCrossed,
            uint256 gasEstimate
        );
}

contract StockTreasury is ReentrancyGuard {
    using SafeERC20 for IERC20;

    error StockTreasury__NotTreasuryOwner(address user);
    error StockTreasury__NotTreasuryCreatorOrAdmin(address user);
    error StockTreasury__UnauthorizedPaymentProcessor(address user);
    error StockTreasury__InvalidAddress();
    error StockTreasury__InvalidAmount();
    error StockTreasury__InvalidPercentage(uint256 percentage);
    error StockTreasury__InvalidSlippageBps(uint256 slippageBps);
    error StockTreasury__InvalidPoolFee(uint24 poolFee);
    error StockTreasury__UnsupportedStock(address stock);
    error StockTreasury__UnsupportedInputToken(address token);
    error StockTreasury__MissingPriceFeed(uint256 treasuryId, address stock);
    error StockTreasury__InvalidPrice(address feed, int256 answer);
    error StockTreasury__StalePrice(address feed, uint256 updatedAt);
    error StockTreasury__InvalidOracleRound(
        address feed,
        uint80 roundId,
        uint80 answeredInRound
    );
    error StockTreasury__InvalidOracleDecimals(
        address feed,
        uint8 feedDecimals,
        uint8 stockDecimals
    );
    error StockTreasury__InsufficientOutput(
        uint256 actual,
        uint256 minimum
    );
    error StockTreasury__InsufficientStockBalance(
        uint256 available,
        uint256 requested
    );

    struct Treasury {
        address creator;
        address[] stockTokens;
    }

    address public constant USDC =
        0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913;

    address public constant UNISWAP_V3_ROUTER =
        0x2626664c2603336E57B271c5C0b26F421741e481;

    address public constant UNISWAP_V3_QUOTER =
        0x3d4e44Eb1374240CE5F1B871ab261CD16335B76a;

    uint256 public constant BPS_DENOMINATOR = 10_000;
    uint256 public constant MAX_SLIPPAGE_BPS = 1_000;
    uint256 public constant MAX_PRICE_AGE = 3 days;
    uint256 private constant USD_DECIMALS = 18;

    IERC20 public immutable INITIAL_STOCK_TOKEN;
    uint24 public immutable INITIAL_POOL_FEE;

    mapping(uint256 => Treasury) public treasuries;

    mapping(uint256 => address) public treasuryCreator;
    mapping(uint256 => address) public treasuryAdmin;
    mapping(uint256 => address) public treasuryStock;

    mapping(uint256 => uint256) public treasuryBuyPercentage;
    mapping(uint256 => uint256) public treasurySlippageBps;

    mapping(uint256 => address) public treasuryInputToken;
    mapping(uint256 => uint24) public treasuryInputPoolFee;

    mapping(uint256 => address) public treasuryPaymentProcessor;

    mapping(uint256 => mapping(address => address))
        public treasuryStockPriceFeed;

    mapping(uint256 => mapping(address => uint256))
        public treasuryStockBalances;

    mapping(uint256 => mapping(address => uint256))
        private treasuryStockIndex;

    mapping(address => uint24) public stockPoolFee;
    mapping(address => bool) public isSupportedStock;

    uint256 public nextTreasuryId;

    event TreasuryCreated(
        uint256 indexed treasuryId,
        address indexed creator
    );

    event TreasuryAdminChanged(
        uint256 indexed treasuryId,
        address indexed admin
    );

    event TreasuryStockChanged(
        uint256 indexed treasuryId,
        address indexed stock,
        uint24 poolFee
    );

    event TreasuryBuyPercentageChanged(
        uint256 indexed treasuryId,
        uint256 percentage
    );

    event TreasurySlippageChanged(
        uint256 indexed treasuryId,
        uint256 slippageBps
    );

    event TreasuryInputTokenChanged(
        uint256 indexed treasuryId,
        address indexed token,
        uint24 poolFee
    );

    event TreasuryPaymentProcessorChanged(
        uint256 indexed treasuryId,
        address indexed processor
    );

    event TreasuryStockPriceFeedChanged(
        uint256 indexed treasuryId,
        address indexed stock,
        address priceFeed
    );

    event StockPurchased(
        uint256 indexed treasuryId,
        address indexed stock,
        uint256 inputAmount,
        uint256 usdcSpent,
        uint256 stockAmount
    );

    event StockWithdrawn(
        uint256 indexed treasuryId,
        address indexed stock,
        address indexed recipient,
        uint256 stockAmount
    );

    modifier onlyCreator(uint256 treasuryId) {
        _onlyCreator(treasuryId);
        _;
    }

    function _onlyCreator(uint256 treasuryId) internal view {
        if (treasuryCreator[treasuryId] != msg.sender) {
            revert StockTreasury__NotTreasuryOwner(msg.sender);
        }
    }

    modifier onlyCreatorOrAdmin(uint256 treasuryId) {
        _onlyCreatorOrAdmin(treasuryId);
        _;
    }

    function _onlyCreatorOrAdmin(uint256 treasuryId) internal view {
        if (
            msg.sender != treasuryCreator[treasuryId] &&
            msg.sender != treasuryAdmin[treasuryId]
        ) {
            revert StockTreasury__NotTreasuryCreatorOrAdmin(msg.sender);
        }
    }

    modifier onlyPaymentProcessor(uint256 treasuryId) {
         _onlyPaymentProcessor(treasuryId);
         _;
     }
 
     function _onlyPaymentProcessor(uint256 treasuryId) view internal {
         if (msg.sender != treasuryPaymentProcessor[treasuryId]) {
             revert StockTreasury__UnauthorizedPaymentProcessor(msg.sender);
         }
    }

    constructor(address stockTokenAddress, uint24 poolFee_) {
        if (
            stockTokenAddress == address(0) ||
            stockTokenAddress.code.length == 0
        ) {
            revert StockTreasury__InvalidAddress();
        }

        INITIAL_STOCK_TOKEN = IERC20(stockTokenAddress);
        INITIAL_POOL_FEE = poolFee_;

        _addSupportedStock(stockTokenAddress, poolFee_);
    }

    // -------------------------------------------------------
    // TREASURY CREATION
    // -------------------------------------------------------

    function createTreasury() external returns (uint256) {
        uint256 treasuryId = nextTreasuryId++;

        treasuryCreator[treasuryId] = msg.sender;
        treasuries[treasuryId].creator = msg.sender;

        treasuryStock[treasuryId] = address(INITIAL_STOCK_TOKEN);

        treasuryBuyPercentage[treasuryId] = 100;
        treasurySlippageBps[treasuryId] = 100;

        _addTreasuryStock(
            treasuryId,
            address(INITIAL_STOCK_TOKEN)
        );

        emit TreasuryCreated(treasuryId, msg.sender);

        emit TreasuryStockChanged(
            treasuryId,
            address(INITIAL_STOCK_TOKEN),
            INITIAL_POOL_FEE
        );

        return treasuryId;
    }

    // -------------------------------------------------------
    // ADMIN CONFIGURATION
    // -------------------------------------------------------

    function setTreasuryAdmin(
        uint256 treasuryId,
        address admin
    ) external onlyCreator(treasuryId) {
        treasuryAdmin[treasuryId] = admin;

        emit TreasuryAdminChanged(treasuryId, admin);
    }

    function setTreasuryPaymentProcessor(
        uint256 treasuryId,
        address processor
    ) external onlyCreatorOrAdmin(treasuryId) {
        if (
            processor == address(0) ||
            processor.code.length == 0
        ) {
            revert StockTreasury__InvalidAddress();
        }

        treasuryPaymentProcessor[treasuryId] = processor;

        emit TreasuryPaymentProcessorChanged(
            treasuryId,
            processor
        );
    }

    function setTreasuryBuyPercentage(
        uint256 treasuryId,
        uint256 percentage
    ) external onlyCreatorOrAdmin(treasuryId) {
        if (percentage == 0 || percentage > 100) {
            revert StockTreasury__InvalidPercentage(percentage);
        }

        treasuryBuyPercentage[treasuryId] = percentage;

        emit TreasuryBuyPercentageChanged(
            treasuryId,
            percentage
        );
    }

    function setTreasurySlippageBps(
        uint256 treasuryId,
        uint256 slippageBps
    ) external onlyCreatorOrAdmin(treasuryId) {
        if (slippageBps > MAX_SLIPPAGE_BPS) {
            revert StockTreasury__InvalidSlippageBps(
                slippageBps
            );
        }

        treasurySlippageBps[treasuryId] = slippageBps;

        emit TreasurySlippageChanged(
            treasuryId,
            slippageBps
        );
    }

    function setTreasuryInputToken(
        uint256 treasuryId,
        address token,
        uint24 poolFee_
    ) external onlyCreatorOrAdmin(treasuryId) {
        if (token == address(0)) {
            if (poolFee_ != 0) {
                revert StockTreasury__InvalidPoolFee(poolFee_);
            }
        } else if (token == USDC) {
            if (poolFee_ != 0) {
                revert StockTreasury__InvalidPoolFee(poolFee_);
            }
        } else {
            if (token.code.length == 0) {
                revert StockTreasury__InvalidAddress();
            }

            if (poolFee_ == 0) {
                revert StockTreasury__InvalidPoolFee(poolFee_);
            }
        }

        treasuryInputToken[treasuryId] = token;
        treasuryInputPoolFee[treasuryId] = poolFee_;

        emit TreasuryInputTokenChanged(
            treasuryId,
            token,
            poolFee_
        );
    }

    function setTreasuryStock(
        uint256 treasuryId,
        address stock,
        uint24 poolFee_
    ) external onlyCreatorOrAdmin(treasuryId) {
        if (
            stock == address(0) ||
            stock.code.length == 0
        ) {
            revert StockTreasury__InvalidAddress();
        }

        _addSupportedStock(stock, poolFee_);

        treasuryStock[treasuryId] = stock;

        _addTreasuryStock(treasuryId, stock);

        emit TreasuryStockChanged(
            treasuryId,
            stock,
            poolFee_
        );
    }

    function setTreasuryStockPriceFeed(
        uint256 treasuryId,
        address stock,
        address priceFeed
    ) external onlyCreatorOrAdmin(treasuryId) {
        if (!isSupportedStock[stock]) {
            revert StockTreasury__UnsupportedStock(stock);
        }

        if (
            priceFeed != address(0) &&
            priceFeed.code.length == 0
        ) {
            revert StockTreasury__InvalidAddress();
        }

        treasuryStockPriceFeed[treasuryId][stock] = priceFeed;

        emit TreasuryStockPriceFeedChanged(
            treasuryId,
            stock,
            priceFeed
        );
    }

    // -------------------------------------------------------
    // STOCK REGISTRY
    // -------------------------------------------------------

    function _addSupportedStock(
        address stock,
        uint24 poolFee_
    ) private {
        isSupportedStock[stock] = true;
        stockPoolFee[stock] = poolFee_;
    }

    function _addTreasuryStock(
        uint256 treasuryId,
        address stock
    ) private {
        if (treasuryStockIndex[treasuryId][stock] != 0) {
            return;
        }

        address[] storage stockTokens =
            treasuries[treasuryId].stockTokens;

        stockTokens.push(stock);

        treasuryStockIndex[treasuryId][stock] =
            stockTokens.length;
    }

    function _removeTreasuryStock(
        uint256 treasuryId,
        address stock
    ) private {
        uint256 indexPlusOne =
            treasuryStockIndex[treasuryId][stock];

        if (indexPlusOne == 0) return;

        uint256 index = indexPlusOne - 1;

        address[] storage stockTokens =
            treasuries[treasuryId].stockTokens;

        uint256 lastIndex = stockTokens.length - 1;

        if (index != lastIndex) {
            address lastStock = stockTokens[lastIndex];

            stockTokens[index] = lastStock;

            treasuryStockIndex[treasuryId][lastStock] =
                index + 1;
        }

        stockTokens.pop();

        delete treasuryStockIndex[treasuryId][stock];
    }

    function getTreasuryStocks(
        uint256 treasuryId
    ) external view returns (address[] memory) {
        return treasuries[treasuryId].stockTokens;
    }

    // -------------------------------------------------------
    // TREASURY VALUE
    // -------------------------------------------------------

    function getTreasuryStockValueUsd(
        uint256 treasuryId
    ) external view returns (uint256 valueUsd18) {
        Treasury storage treasury = treasuries[treasuryId];

        uint256 stockCount = treasury.stockTokens.length;

        for (uint256 i; i < stockCount; ++i) {
            address stock = treasury.stockTokens[i];

            uint256 stockBalance =
                treasuryStockBalances[treasuryId][stock];

            if (stockBalance == 0) continue;

            address feedAddress =
                treasuryStockPriceFeed[treasuryId][stock];

            if (feedAddress == address(0)) {
                revert StockTreasury__MissingPriceFeed(
                    treasuryId,
                    stock
                );
            }

            valueUsd18 += _getStockValueUsd18(
                stock,
                stockBalance,
                feedAddress
            );
        }
    }

    function _getStockValueUsd18(
        address stock,
        uint256 stockBalance,
        address feedAddress
    ) private view returns (uint256) {
        AggregatorV3Interface feed =
            AggregatorV3Interface(feedAddress);

        (
            uint80 roundId,
            int256 answer,
            ,
            uint256 updatedAt,
            uint80 answeredInRound
        ) = feed.latestRoundData();

        if (answer <= 0) {
            revert StockTreasury__InvalidPrice(
                feedAddress,
                answer
            );
        }

        if (
            updatedAt == 0 ||
            updatedAt > block.timestamp ||
            block.timestamp - updatedAt > MAX_PRICE_AGE
        ) {
            revert StockTreasury__StalePrice(
                feedAddress,
                updatedAt
            );
        }

        if (answeredInRound < roundId) {
            revert StockTreasury__InvalidOracleRound(
                feedAddress,
                roundId,
                answeredInRound
            );
        }

        uint8 feedDecimals = feed.decimals();
        uint8 stockDecimals =
            IERC20Metadata(stock).decimals();

        if (
            feedDecimals > 77 ||
            stockDecimals > USD_DECIMALS
        ) {
            revert StockTreasury__InvalidOracleDecimals(
                feedAddress,
                feedDecimals,
                stockDecimals
            );
        }

        uint256 stockAmount18 = Math.mulDiv(
            stockBalance,
            10 ** USD_DECIMALS,
            10 ** uint256(stockDecimals)
        );

        uint256 priceUsd18 = Math.mulDiv(
            uint256(answer),
            10 ** USD_DECIMALS,
            10 ** uint256(feedDecimals)
        );

        return Math.mulDiv(
            stockAmount18,
            priceUsd18,
            10 ** USD_DECIMALS
        );
    }

    // -------------------------------------------------------
    // DEPOSIT AND BUY STOCK
    // -------------------------------------------------------

    /*
        amountIn = GROSS PAYMENT AMOUNT HELD BY PROCESSOR.

        StockTreasury pulls only treasuryBuyPercentage of amountIn
        from the authorized payment processor.

        The processor must approve StockTreasury to spend the
        configured input token. This approval is established at
        the processor level, not by individual users.
    */

    function depositAndBuyStock(
        uint256 treasuryId,
        uint256 amountIn
    )
        external
        nonReentrant
        onlyPaymentProcessor(treasuryId)
        returns (uint256 stockBought)
    {
        if (amountIn == 0) {
            revert StockTreasury__InvalidAmount();
        }

        address stock = treasuryStock[treasuryId];

        if (!isSupportedStock[stock]) {
            revert StockTreasury__UnsupportedStock(stock);
        }

        address tokenIn =
            treasuryInputToken[treasuryId];

        if (tokenIn == address(0)) {
            revert StockTreasury__UnsupportedInputToken(
                tokenIn
            );
        }

        uint256 percentage =
            treasuryBuyPercentage[treasuryId];

        uint256 amountToUse = Math.mulDiv(
            amountIn,
            percentage,
            100,
            Math.Rounding.Ceil
        );

        if (amountToUse == 0) {
            revert StockTreasury__InvalidAmount();
        }

        IERC20 inputToken = IERC20(tokenIn);

        // Pull allocated funds from authorized processor.
        uint256 inputBalanceBefore =
            inputToken.balanceOf(address(this));

        inputToken.safeTransferFrom(
            msg.sender,
            address(this),
            amountToUse
        );

        uint256 actualInputReceived =
            inputToken.balanceOf(address(this)) -
            inputBalanceBefore;

        if (actualInputReceived == 0) {
            revert StockTreasury__InvalidAmount();
        }

        // Convert input token into USDC if necessary.
        uint256 usdcReceived;

        if (tokenIn == USDC) {
            usdcReceived = actualInputReceived;
        } else {
            usdcReceived = _convertInputToUsdc(
                treasuryId,
                tokenIn,
                actualInputReceived
            );
        }

        stockBought = _buyStock(
            treasuryId,
            stock,
            usdcReceived
        );

        // Credit this treasury only for actual stock received.
        treasuryStockBalances[treasuryId][stock] +=
            stockBought;

        _addTreasuryStock(treasuryId, stock);

        emit StockPurchased(
            treasuryId,
            stock,
            actualInputReceived,
            usdcReceived,
            stockBought
        );
    }

    function _minimumOutput(
        uint256 quotedAmount,
        uint256 treasuryId
    ) private view returns (uint256) {
        return Math.mulDiv(
            quotedAmount,
            BPS_DENOMINATOR - treasurySlippageBps[treasuryId],
            BPS_DENOMINATOR
        );
    }

    function _convertInputToUsdc(
        uint256 treasuryId,
        address tokenIn,
        uint256 amountIn
    ) private returns (uint256 usdcReceived) {
        uint24 inputPoolFee = treasuryInputPoolFee[treasuryId];
        (
            uint256 quotedUsdcAmount,
            ,
            ,
        ) = IUniswapV3QuoterV2(
            UNISWAP_V3_QUOTER
        ).quoteExactInputSingle(
            IUniswapV3QuoterV2.QuoteExactInputSingleParams({
                tokenIn: tokenIn,
                tokenOut: USDC,
                amountIn: amountIn,
                fee: inputPoolFee,
                sqrtPriceLimitX96: 0
            })
        );

        uint256 minUsdcAmount = _minimumOutput(
            quotedUsdcAmount,
            treasuryId
        );
        uint256 usdcBalanceBefore =
            IERC20(USDC).balanceOf(address(this));

        IERC20(tokenIn).forceApprove(
            UNISWAP_V3_ROUTER,
            amountIn
        );
        IUniswapV3SwapRouter(UNISWAP_V3_ROUTER).exactInputSingle(
            IUniswapV3SwapRouter.ExactInputSingleParams({
                tokenIn: tokenIn,
                tokenOut: USDC,
                fee: inputPoolFee,
                recipient: address(this),
                deadline: block.timestamp,
                amountIn: amountIn,
                amountOutMinimum: minUsdcAmount,
                sqrtPriceLimitX96: 0
            })
        );
        IERC20(tokenIn).forceApprove(UNISWAP_V3_ROUTER, 0);

        usdcReceived =
            IERC20(USDC).balanceOf(address(this)) -
            usdcBalanceBefore;
        if (usdcReceived < minUsdcAmount) {
            revert StockTreasury__InsufficientOutput(
                usdcReceived,
                minUsdcAmount
            );
        }
    }

    function _buyStock(
        uint256 treasuryId,
        address stock,
        uint256 usdcAmount
    ) private returns (uint256 stockBought) {
        (
            uint256 quotedStockAmount,
            ,
            ,
        ) = IUniswapV3QuoterV2(
            UNISWAP_V3_QUOTER
        ).quoteExactInputSingle(
            IUniswapV3QuoterV2.QuoteExactInputSingleParams({
                tokenIn: USDC,
                tokenOut: stock,
                amountIn: usdcAmount,
                fee: stockPoolFee[stock],
                sqrtPriceLimitX96: 0
            })
        );

        uint256 minStockAmount = _minimumOutput(
            quotedStockAmount,
            treasuryId
        );
        IERC20 stockToken = IERC20(stock);
        uint256 stockBalanceBefore =
            stockToken.balanceOf(address(this));

        IERC20(USDC).forceApprove(
            UNISWAP_V3_ROUTER,
            usdcAmount
        );
        IUniswapV3SwapRouter(UNISWAP_V3_ROUTER).exactInputSingle(
            IUniswapV3SwapRouter.ExactInputSingleParams({
                tokenIn: USDC,
                tokenOut: stock,
                fee: stockPoolFee[stock],
                recipient: address(this),
                deadline: block.timestamp,
                amountIn: usdcAmount,
                amountOutMinimum: minStockAmount,
                sqrtPriceLimitX96: 0
            })
        );
        IERC20(USDC).forceApprove(UNISWAP_V3_ROUTER, 0);

        stockBought =
            stockToken.balanceOf(address(this)) -
            stockBalanceBefore;
        if (stockBought < minStockAmount) {
            revert StockTreasury__InsufficientOutput(
                stockBought,
                minStockAmount
            );
        }
    }

    // -------------------------------------------------------
    // WITHDRAWALS
    // -------------------------------------------------------

    function withdrawStock(
        uint256 treasuryId,
        address stock,
        uint256 stockAmount,
        address recipient
    )
        external
        onlyCreatorOrAdmin(treasuryId)
        nonReentrant
    {
        if (recipient == address(0)) {
            revert StockTreasury__InvalidAddress();
        }

        uint256 balance =
            treasuryStockBalances[treasuryId][stock];

        if (
            stockAmount == 0 ||
            stockAmount > balance
        ) {
            revert StockTreasury__InsufficientStockBalance(
                balance,
                stockAmount
            );
        }

        treasuryStockBalances[treasuryId][stock] =
            balance - stockAmount;

        if (balance == stockAmount) {
            _removeTreasuryStock(
                treasuryId,
                stock
            );
        }

        IERC20(stock).safeTransfer(
            recipient,
            stockAmount
        );

        emit StockWithdrawn(
            treasuryId,
            stock,
            recipient,
            stockAmount
        );
    }
}