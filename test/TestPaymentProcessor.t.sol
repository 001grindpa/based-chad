// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import {Test} from "forge-std/Test.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";
import {ERC20Mock} from "@openzeppelin/contracts/mocks/token/ERC20Mock.sol";
import {
    CommunityPaymentProcessor,
    IStockTreasury
} from "../src/PaymentProcessor.sol";
import {
    StockTreasury,
    IUniswapV3SwapRouter,
    IUniswapV3QuoterV2
} from "../src/Treasury.sol";

contract MockProcessorRouter {
    using SafeERC20 for IERC20;

    function exactInputSingle(
        IUniswapV3SwapRouter.ExactInputSingleParams calldata params
    ) external returns (uint256 amountOut) {
        require(params.deadline >= block.timestamp, "expired");
        IERC20(params.tokenIn).safeTransferFrom(
            msg.sender,
            address(this),
            params.amountIn
        );
        amountOut = params.amountIn * 2;
        require(amountOut >= params.amountOutMinimum, "slippage");
        IERC20(params.tokenOut).safeTransfer(params.recipient, amountOut);
    }
}

contract MockProcessorQuoter {
    function quoteExactInputSingle(
        IUniswapV3QuoterV2.QuoteExactInputSingleParams memory params
    ) external pure returns (uint256, uint160, uint32, uint256) {
        return (params.amountIn * 2, 0, 0, 0);
    }
}

contract MockProcessorTreasury is IStockTreasury {
    using SafeERC20 for IERC20;

    IERC20 public token;
    uint256 public percentage;
    address public processor;
    uint256 public lastGrossAmount;
    uint256 public lastAllocation;

    constructor(address token_, uint256 percentage_) {
        token = IERC20(token_);
        percentage = percentage_;
    }

    function setProcessor(address processor_) external {
        processor = processor_;
    }

    function setPercentage(uint256 percentage_) external {
        percentage = percentage_;
    }

    function setInputToken(address token_) external {
        token = IERC20(token_);
    }

    function treasuryBuyPercentage(
        uint256
    ) external view returns (uint256) {
        return percentage;
    }

    function treasuryInputToken(
        uint256
    ) external view returns (address) {
        return address(token);
    }

    function depositAndBuyStock(
        uint256,
        uint256 amountIn
    ) external returns (uint256 stockBought) {
        require(msg.sender == processor, "unauthorized processor");
        uint256 allocation = Math.mulDiv(
            amountIn,
            percentage,
            100,
            Math.Rounding.Ceil
        );
        token.safeTransferFrom(msg.sender, address(this), allocation);
        lastGrossAmount = amountIn;
        lastAllocation = allocation;
        return allocation * 2;
    }
}

contract TestPaymentProcessor is Test {
    address private constant BASE_USDC =
        0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913;
    address private constant UNISWAP_ROUTER =
        0x2626664c2603336E57B271c5C0b26F421741e481;
    address private constant UNISWAP_QUOTER =
        0x3d4e44Eb1374240CE5F1B871ab261CD16335B76a;

    ERC20Mock private paymentToken;
    ERC20Mock private otherToken;
    MockProcessorTreasury private treasury;
    CommunityPaymentProcessor private processor;

    address private payer = makeAddr("payer");
    address private revenueRecipient = makeAddr("revenue");
    uint256 private constant TREASURY_ID = 7;

    function setUp() public {
        paymentToken = new ERC20Mock();
        otherToken = new ERC20Mock();
        treasury = new MockProcessorTreasury(
            address(paymentToken),
            33
        );
        processor = new CommunityPaymentProcessor(
            address(paymentToken),
            address(treasury),
            TREASURY_ID,
            revenueRecipient
        );
        treasury.setProcessor(address(processor));

        paymentToken.mint(payer, 1_000);
        vm.prank(payer);
        paymentToken.approve(address(processor), type(uint256).max);
    }

    function testPaySplitsGrossPaymentAndClearsTreasuryAllowance() public {
        vm.prank(payer);
        uint256 stockBought = processor.pay(101);

        assertEq(stockBought, 68);
        assertEq(treasury.lastGrossAmount(), 101);
        assertEq(treasury.lastAllocation(), 34);
        assertEq(paymentToken.balanceOf(address(treasury)), 34);
        assertEq(paymentToken.balanceOf(revenueRecipient), 67);
        assertEq(paymentToken.balanceOf(address(processor)), 0);
        assertEq(
            paymentToken.allowance(address(processor), address(treasury)),
            0
        );
    }

    function testPayRejectsZeroAmountAndInvalidTreasuryPercentage() public {
        vm.expectRevert(
            CommunityPaymentProcessor.PaymentProcessor__InvalidAmount.selector
        );
        vm.prank(payer);
        processor.pay(0);

        treasury.setPercentage(0);
        vm.expectRevert(
            CommunityPaymentProcessor.PaymentProcessor__InvalidPercentage.selector
        );
        vm.prank(payer);
        processor.pay(100);

        assertEq(paymentToken.balanceOf(payer), 1_000);
        assertEq(paymentToken.balanceOf(address(processor)), 0);
    }

    function testPayRejectsTreasuryConfiguredForDifferentInputToken() public {
        treasury.setInputToken(address(otherToken));

        vm.expectRevert(
            CommunityPaymentProcessor
                .PaymentProcessor__InvalidTreasuryConfiguration
                .selector
        );
        vm.prank(payer);
        processor.pay(100);

        assertEq(paymentToken.balanceOf(payer), 1_000);
    }

    function testOnlyOwnerCanChangeConfiguration() public {
        vm.expectRevert(
            CommunityPaymentProcessor.PaymentProcessor__Unauthorized.selector
        );
        vm.prank(payer);
        processor.setRevenueRecipient(makeAddr("attacker"));
    }

    function testPaymentProcessorBuysStockThroughAuthorizedTreasury() public {
        vm.etch(BASE_USDC, address(new ERC20Mock()).code);
        vm.etch(
            UNISWAP_ROUTER,
            address(new MockProcessorRouter()).code
        );
        vm.etch(
            UNISWAP_QUOTER,
            address(new MockProcessorQuoter()).code
        );

        ERC20Mock usdc = ERC20Mock(BASE_USDC);
        ERC20Mock stock = new ERC20Mock();
        stock.mint(UNISWAP_ROUTER, 1_000);

        StockTreasury realTreasury = new StockTreasury(
            address(stock),
            3_000
        );
        uint256 id = realTreasury.createTreasury();
        realTreasury.setTreasuryInputToken(id, BASE_USDC, 0);
        realTreasury.setTreasuryBuyPercentage(id, 33);

        CommunityPaymentProcessor realProcessor =
            new CommunityPaymentProcessor(
                BASE_USDC,
                address(realTreasury),
                id,
                revenueRecipient
            );
        realTreasury.setTreasuryPaymentProcessor(
            id,
            address(realProcessor)
        );

        usdc.mint(payer, 101);
        vm.prank(payer);
        usdc.approve(address(realProcessor), 101);
        vm.prank(payer);
        uint256 stockBought = realProcessor.pay(101);

        assertEq(stockBought, 68);
        assertEq(usdc.balanceOf(revenueRecipient), 67);
        assertEq(stock.balanceOf(address(realTreasury)), 68);
        assertEq(
            realTreasury.treasuryStockBalances(id, address(stock)),
            68
        );
    }
}
