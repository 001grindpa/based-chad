// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import {Test} from "forge-std/Test.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {StockTreasury, IUniswapV3SwapRouter, IUniswapV3QuoterV2} from "../src/Treasury.sol";
import { ERC20Mock } from "@openzeppelin/contracts/mocks/token/ERC20Mock.sol";

contract MockAuthorizedProcessor {
    using SafeERC20 for IERC20;

    function deposit(
        StockTreasury treasury,
        uint256 treasuryId,
        IERC20 token,
        address payer,
        uint256 grossAmount,
        address revenueRecipient
    ) external returns (uint256 stockBought) {
        token.safeTransferFrom(payer, address(this), grossAmount);
        token.forceApprove(address(treasury), grossAmount);
        stockBought = treasury.depositAndBuyStock(treasuryId, grossAmount);
        token.forceApprove(address(treasury), 0);
        token.safeTransfer(
            revenueRecipient,
            token.balanceOf(address(this))
        );
    }
}

contract MockUniswapV3Router {
    mapping(address => uint256) private outputRateBps;

    function setOutputMultiplier(address tokenOut, uint256 multiplier) external {
        outputRateBps[tokenOut] = multiplier * 10_000;
    }

    function setOutputBps(address tokenOut, uint256 rateBps) external {
        outputRateBps[tokenOut] = rateBps;
    }

    function exactInputSingle(
        IUniswapV3SwapRouter.ExactInputSingleParams calldata params
    ) external returns (uint256 amountOut) {
        require(IERC20(params.tokenIn).transferFrom(msg.sender, address(this), params.amountIn), "transfer in");
        uint256 rateBps = outputRateBps[params.tokenOut];
        amountOut =
            (params.amountIn * (rateBps == 0 ? 20_000 : rateBps)) /
            10_000;
        require(amountOut >= params.amountOutMinimum, "slippage");
        require(IERC20(params.tokenOut).transfer(params.recipient, amountOut), "transfer out");
    }
}

contract MockUniswapV3Quoter {
    function quoteExactInputSingle(IUniswapV3QuoterV2.QuoteExactInputSingleParams memory params)
        external
        pure
        returns (uint256 amountOut, uint160, uint32, uint256)
    {
        return (params.amountIn * 2, 0, 0, 0);
    }
}

contract MockChainlinkPriceFeed {
    uint8 private immutable feedDecimals;
    int256 private answer;
    uint256 private updatedAt;

    constructor(uint8 decimals_, int256 answer_, uint256 updatedAt_) {
        feedDecimals = decimals_;
        answer = answer_;
        updatedAt = updatedAt_;
    }

    function decimals() external view returns (uint8) {
        return feedDecimals;
    }

    function latestRoundData()
        external
        view
        returns (uint80 roundId, int256 answer_, uint256 startedAt, uint256 updatedAt_, uint80 answeredInRound)
    {
        return (1, answer, updatedAt, updatedAt, 1);
    }
}

contract TestTreasury is Test {
    address private constant USDC = 0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913;
    address private constant ROUTER = 0x2626664c2603336E57B271c5C0b26F421741e481;
    address private constant QUOTER = 0x3d4e44Eb1374240CE5F1B871ab261CD16335B76a;
    uint24 private constant POOL_FEE = 3000;
    uint24 private constant ALTERNATE_POOL_FEE = 500;

    function testRouterSelectorMatchesSwapRouter02() public pure {
        assert(
            IUniswapV3SwapRouter.exactInputSingle.selector ==
                bytes4(0x04e45aaf)
        );
    }

    StockTreasury private treasury;
    MockAuthorizedProcessor private processor;
    ERC20Mock private usdc;
    ERC20Mock private incomingToken;
    ERC20Mock private stock;
    ERC20Mock private alternateStock;
    address private owner = makeAddr("owner");
    address private admin = makeAddr("admin");
    address private member = makeAddr("member");
    address private recipient = makeAddr("recipient");
    address private attacker = makeAddr("attacker");
    uint256 private treasuryId;

    function setUp() public {
        address usdcImplementation = address(new ERC20Mock());
        address routerImplementation = address(new MockUniswapV3Router());
        address quoterImplementation = address(new MockUniswapV3Quoter());
        vm.etch(USDC, usdcImplementation.code);
        vm.etch(ROUTER, routerImplementation.code);
        vm.etch(QUOTER, quoterImplementation.code);

        usdc = ERC20Mock(USDC);
        incomingToken = new ERC20Mock();
        stock = new ERC20Mock();
        alternateStock = new ERC20Mock();
        treasury = new StockTreasury(address(stock), POOL_FEE);
        processor = new MockAuthorizedProcessor();

        stock.mint(ROUTER, 1_000_000);
        alternateStock.mint(ROUTER, 1_000_000);
        usdc.mint(owner, 1_000);
        usdc.mint(member, 1_000);
        usdc.mint(ROUTER, 1_000);
        incomingToken.mint(member, 1_000);

        vm.prank(owner);
        treasuryId = treasury.createTreasury();
        vm.prank(owner);
        treasury.setTreasuryInputToken(treasuryId, USDC, 0);
        vm.prank(owner);
        treasury.setTreasuryPaymentProcessor(treasuryId, address(processor));
        vm.prank(owner);
        usdc.approve(address(processor), type(uint256).max);
        vm.prank(member);
        usdc.approve(address(processor), type(uint256).max);
        vm.prank(member);
        incomingToken.approve(address(processor), type(uint256).max);
    }

    function testCreatorCanSetChangeAndRemoveAdmin() public {
        vm.prank(owner);
        treasury.setTreasuryAdmin(treasuryId, admin);
        assertEq(treasury.treasuryAdmin(treasuryId), admin);

        vm.prank(owner);
        treasury.setTreasuryAdmin(treasuryId, address(0));
        assertEq(treasury.treasuryAdmin(treasuryId), address(0));
    }

    function testOnlyCreatorCanSetAdmin() public {
        vm.expectRevert(abi.encodeWithSelector(StockTreasury.StockTreasury__NotTreasuryOwner.selector, attacker));
        vm.prank(attacker);
        treasury.setTreasuryAdmin(treasuryId, admin);
    }

    function testCreatorOrAdminCanSetBuyPercentageAndInvalidValuesRevert() public {
        assertEq(treasury.treasuryBuyPercentage(treasuryId), 100);

        vm.prank(owner);
        treasury.setTreasuryBuyPercentage(treasuryId, 1);
        assertEq(treasury.treasuryBuyPercentage(treasuryId), 1);

        vm.prank(owner);
        treasury.setTreasuryAdmin(treasuryId, admin);
        vm.prank(admin);
        treasury.setTreasuryBuyPercentage(treasuryId, 25);
        assertEq(treasury.treasuryBuyPercentage(treasuryId), 25);

        vm.expectRevert(
            abi.encodeWithSelector(StockTreasury.StockTreasury__NotTreasuryCreatorOrAdmin.selector, attacker)
        );
        vm.prank(attacker);
        treasury.setTreasuryBuyPercentage(treasuryId, 50);

        vm.expectRevert(abi.encodeWithSelector(StockTreasury.StockTreasury__InvalidPercentage.selector, 0));
        vm.prank(owner);
        treasury.setTreasuryBuyPercentage(treasuryId, 0);

        vm.expectRevert(abi.encodeWithSelector(StockTreasury.StockTreasury__InvalidPercentage.selector, 101));
        vm.prank(owner);
        treasury.setTreasuryBuyPercentage(treasuryId, 101);
    }

    function testCreatorOrAdminCanSetSlippageAndInvalidValuesRevert() public {
        assertEq(treasury.treasurySlippageBps(treasuryId), 100);

        vm.prank(owner);
        treasury.setTreasuryAdmin(treasuryId, admin);
        vm.prank(admin);
        treasury.setTreasurySlippageBps(treasuryId, 250);
        assertEq(treasury.treasurySlippageBps(treasuryId), 250);

        vm.expectRevert(
            abi.encodeWithSelector(StockTreasury.StockTreasury__NotTreasuryCreatorOrAdmin.selector, attacker)
        );
        vm.prank(attacker);
        treasury.setTreasurySlippageBps(treasuryId, 500);

        vm.expectRevert(abi.encodeWithSelector(StockTreasury.StockTreasury__InvalidSlippageBps.selector, 1_001));
        vm.prank(owner);
        treasury.setTreasurySlippageBps(treasuryId, 1_001);
    }

    function testCreatorOrAdminCanConfigureAndRemoveInputToken() public {
        assertEq(treasury.treasuryInputToken(treasuryId), USDC);
        assertEq(treasury.treasuryInputPoolFee(treasuryId), 0);

        vm.prank(owner);
        treasury.setTreasuryAdmin(treasuryId, admin);
        vm.prank(admin);
        treasury.setTreasuryInputToken(treasuryId, address(incomingToken), ALTERNATE_POOL_FEE);
        assertEq(treasury.treasuryInputToken(treasuryId), address(incomingToken));
        assertEq(treasury.treasuryInputPoolFee(treasuryId), ALTERNATE_POOL_FEE);

        vm.prank(admin);
        treasury.setTreasuryInputToken(treasuryId, address(0), 0);
        assertEq(treasury.treasuryInputToken(treasuryId), address(0));
        assertEq(treasury.treasuryInputPoolFee(treasuryId), 0);

        vm.expectRevert(abi.encodeWithSelector(StockTreasury.StockTreasury__InvalidPoolFee.selector, 0));
        vm.prank(owner);
        treasury.setTreasuryInputToken(treasuryId, address(incomingToken), 0);
    }

    function testOnlyCreatorOrAdminCanConfigureInputToken() public {
        vm.expectRevert(
            abi.encodeWithSelector(StockTreasury.StockTreasury__NotTreasuryCreatorOrAdmin.selector, attacker)
        );
        vm.prank(attacker);
        treasury.setTreasuryInputToken(treasuryId, address(alternateStock), POOL_FEE);
    }

    function testAnyoneCanReadTreasuryStockValueInUsd() public {
        MockChainlinkPriceFeed feed =
            new MockChainlinkPriceFeed(8, 20_000_000_000, block.timestamp);
        vm.prank(owner);
        treasury.setTreasuryStockPriceFeed(treasuryId, address(stock), address(feed));

        usdc.mint(owner, 1e18);
        stock.mint(ROUTER, 2e18);
        vm.prank(owner);
        _depositUsdc(owner, treasuryId, 1e18);

        vm.prank(attacker);
        assertEq(treasury.getTreasuryStockValueUsd(treasuryId), 400e18);
    }

    function testTreasuryStockValueIncludesPreviouslySelectedStocks() public {
        MockChainlinkPriceFeed stockFeed =
            new MockChainlinkPriceFeed(8, 20_000_000_000, block.timestamp);
        MockChainlinkPriceFeed alternateStockFeed =
            new MockChainlinkPriceFeed(8, 20_000_000_000, block.timestamp);
        vm.prank(owner);
        treasury.setTreasuryStockPriceFeed(treasuryId, address(stock), address(stockFeed));
        vm.prank(owner);
        _depositUsdc(owner, treasuryId, 100);

        vm.prank(owner);
        treasury.setTreasuryStock(treasuryId, address(alternateStock), ALTERNATE_POOL_FEE);
        vm.prank(owner);
        treasury.setTreasuryStockPriceFeed(treasuryId, address(alternateStock), address(alternateStockFeed));
        vm.prank(member);
        _depositUsdc(member, treasuryId, 100);

        assertEq(treasury.getTreasuryStockValueUsd(treasuryId), 80_000);
    }

    function testStockValueRevertsWithoutConfiguredPriceFeed() public {
        usdc.mint(owner, 100);
        vm.prank(owner);
        _depositUsdc(owner, treasuryId, 100);

        vm.expectRevert(
            abi.encodeWithSelector(
                StockTreasury.StockTreasury__MissingPriceFeed.selector,
                treasuryId,
                address(stock)
            )
        );
        treasury.getTreasuryStockValueUsd(treasuryId);
    }

    function testStockValueRevertsForStalePriceFeed() public {
        vm.warp(10 days);
        MockChainlinkPriceFeed feed =
            new MockChainlinkPriceFeed(8, 20_000_000_000, block.timestamp - treasury.MAX_PRICE_AGE() - 1);
        vm.prank(owner);
        treasury.setTreasuryStockPriceFeed(treasuryId, address(stock), address(feed));

        usdc.mint(owner, 100);
        vm.prank(owner);
        _depositUsdc(owner, treasuryId, 100);

        vm.expectRevert(
            abi.encodeWithSelector(
                StockTreasury.StockTreasury__StalePrice.selector,
                address(feed),
                block.timestamp - treasury.MAX_PRICE_AGE() - 1
            )
        );
        treasury.getTreasuryStockValueUsd(treasuryId);
    }

    function testOnlyCreatorOrAdminCanSetStockPriceFeed() public {
        MockChainlinkPriceFeed feed = new MockChainlinkPriceFeed(8, 20_000_000_000, block.timestamp);
        vm.expectRevert(
            abi.encodeWithSelector(StockTreasury.StockTreasury__NotTreasuryCreatorOrAdmin.selector, attacker)
        );
        vm.prank(attacker);
        treasury.setTreasuryStockPriceFeed(treasuryId, address(stock), address(feed));
    }

    function testBuyPercentageRoundsUpAndUsesAllSelectedUsdc() public {
        vm.prank(owner);
        treasury.setTreasuryBuyPercentage(treasuryId, 33);

        uint256 stockBought = _depositUsdc(member, treasuryId, 101);

        assertEq(stockBought, 68);
        assertEq(usdc.balanceOf(address(treasury)), 0);
        assertEq(treasury.treasuryStockBalances(treasuryId, address(stock)), 68);
    }

    function testNonUsdcDepositConvertsSelectedInputAndBuysAllUsdc() public {
        vm.prank(owner);
        treasury.setTreasuryBuyPercentage(treasuryId, 25);
        vm.prank(owner);
        treasury.setTreasuryInputToken(treasuryId, address(incomingToken), POOL_FEE);

        uint256 stockBought = _depositToken(
            member,
            treasuryId,
            incomingToken,
            100
        );

        assertEq(stockBought, 100);
        assertEq(incomingToken.balanceOf(member), 900);
        assertEq(usdc.balanceOf(address(treasury)), 0);
        assertEq(treasury.treasuryStockBalances(treasuryId, address(stock)), 100);
    }

    function testNonUsdcDepositRevertsWhenConversionExceedsConfiguredSlippage() public {
        MockUniswapV3Router(ROUTER).setOutputMultiplier(USDC, 1);
        vm.prank(owner);
        treasury.setTreasuryInputToken(treasuryId, address(incomingToken), POOL_FEE);

        vm.expectRevert(bytes("slippage"));
        _depositToken(member, treasuryId, incomingToken, 100);

        assertEq(incomingToken.balanceOf(member), 1_000);
        assertEq(usdc.balanceOf(address(treasury)), 0);
    }

    function testInputConversionUsesConfiguredSlippageAtAndBelowBoundary() public {
        vm.prank(owner);
        treasury.setTreasuryInputToken(treasuryId, address(incomingToken), POOL_FEE);
        vm.prank(owner);
        treasury.setTreasurySlippageBps(treasuryId, 250);
        MockUniswapV3Router(ROUTER).setOutputBps(USDC, 19_500);

        assertEq(
            _depositToken(member, treasuryId, incomingToken, 100),
            390
        );

        MockUniswapV3Router(ROUTER).setOutputBps(USDC, 19_499);
        vm.expectRevert(bytes("slippage"));
        _depositToken(member, treasuryId, incomingToken, 100);
    }

    function testAdminSelectsStockAndMemberDepositBuysIt() public {
        address[] memory initialStocks = treasury.getTreasuryStocks(treasuryId);
        assertEq(initialStocks.length, 1);
        assertEq(initialStocks[0], address(stock));

        _depositUsdc(member, treasuryId, 100);

        vm.prank(owner);
        treasury.setTreasuryAdmin(treasuryId, admin);

        vm.prank(admin);
        treasury.setTreasuryStock(treasuryId, address(alternateStock), ALTERNATE_POOL_FEE);

        assertEq(treasury.treasuryStock(treasuryId), address(alternateStock));
        assertTrue(treasury.isSupportedStock(address(alternateStock)));
        assertEq(treasury.stockPoolFee(address(alternateStock)), ALTERNATE_POOL_FEE);
        address[] memory selectedStocks = treasury.getTreasuryStocks(treasuryId);
        assertEq(selectedStocks.length, 2);
        assertEq(selectedStocks[0], address(stock));
        assertEq(selectedStocks[1], address(alternateStock));

        uint256 stockBought = _depositUsdc(member, treasuryId, 100);
        assertEq(stockBought, 200);
        assertEq(alternateStock.balanceOf(address(treasury)), 200);
        assertEq(stock.balanceOf(address(treasury)), 200);
        assertEq(usdc.balanceOf(address(treasury)), 0);
        assertEq(treasury.treasuryStockBalances(treasuryId, address(alternateStock)), 200);
        assertEq(treasury.treasuryStockBalances(treasuryId, address(stock)), 200);

        vm.prank(admin);
        treasury.withdrawStock(treasuryId, address(stock), 200, recipient);
        address[] memory remainingStocksAfterSwapRemoval = treasury.getTreasuryStocks(treasuryId);
        assertEq(remainingStocksAfterSwapRemoval.length, 1);
        assertEq(remainingStocksAfterSwapRemoval[0], address(alternateStock));

        vm.prank(admin);
        treasury.withdrawStock(treasuryId, address(alternateStock), 75, recipient);
        assertEq(alternateStock.balanceOf(recipient), 75);

        assertEq(treasury.treasuryStockBalances(treasuryId, address(alternateStock)), 125);
        assertEq(treasury.getTreasuryStocks(treasuryId).length, 1);

        vm.prank(admin);
        treasury.withdrawStock(treasuryId, address(alternateStock), 125, recipient);
        assertEq(treasury.treasuryStockBalances(treasuryId, address(alternateStock)), 0);
        address[] memory remainingStocks = treasury.getTreasuryStocks(treasuryId);
        assertEq(remainingStocks.length, 0);

        _depositUsdc(member, treasuryId, 10);
        address[] memory repurchasedStocks = treasury.getTreasuryStocks(treasuryId);
        assertEq(repurchasedStocks.length, 1);
        assertEq(repurchasedStocks[0], address(alternateStock));
    }

    function testCreatorCanWithdrawStock() public {
        _depositUsdc(owner, treasuryId, 100);

        vm.prank(owner);
        treasury.withdrawStock(treasuryId, address(stock), 200, recipient);
        assertEq(stock.balanceOf(recipient), 200);

        assertEq(treasury.treasuryStockBalances(treasuryId, address(stock)), 0);
    }

    function testNonAdminCannotWithdrawStock() public {
        _depositUsdc(owner, treasuryId, 100);

        vm.expectRevert(
            abi.encodeWithSelector(StockTreasury.StockTreasury__NotTreasuryCreatorOrAdmin.selector, attacker)
        );
        vm.prank(attacker);
        treasury.withdrawStock(treasuryId, address(stock), 1, recipient);
    }

    function testOnlyCreatorOrAdminCanSelectStock() public {
        vm.expectRevert(
            abi.encodeWithSelector(StockTreasury.StockTreasury__NotTreasuryCreatorOrAdmin.selector, attacker)
        );
        vm.prank(attacker);
        treasury.setTreasuryStock(treasuryId, address(alternateStock), ALTERNATE_POOL_FEE);
    }

    function testNonUsdcDepositRequiresConfiguredInputToken() public {
        vm.prank(owner);
        treasury.setTreasuryInputToken(treasuryId, address(0), 0);

        vm.expectRevert(
            abi.encodeWithSelector(
                StockTreasury.StockTreasury__UnsupportedInputToken.selector,
                address(0)
            )
        );
        _depositUsdc(member, treasuryId, 100);
    }

    function testSwapRevertsWhenMinimumOutputIsNotMet() public {
        MockUniswapV3Router(ROUTER).setOutputMultiplier(address(stock), 1);

        vm.expectRevert(bytes("slippage"));
        _depositUsdc(owner, treasuryId, 100);

        assertEq(usdc.balanceOf(owner), 1_000);
        assertEq(stock.balanceOf(address(treasury)), 0);
    }

    function _depositUsdc(
        address payer,
        uint256 id,
        uint256 amount
    ) private returns (uint256) {
        return _depositToken(payer, id, usdc, amount);
    }

    function _depositToken(
        address payer,
        uint256 id,
        IERC20 token,
        uint256 amount
    ) private returns (uint256) {
        return processor.deposit(
            treasury,
            id,
            token,
            payer,
            amount,
            recipient
        );
    }
}
