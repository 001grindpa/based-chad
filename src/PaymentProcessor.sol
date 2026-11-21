// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";

interface IStockTreasury {
    function depositAndBuyStock(
        uint256 treasuryId,
        uint256 amountIn
    ) external returns (uint256 stockBought);

    function treasuryBuyPercentage(
        uint256 treasuryId
    ) external view returns (uint256);

    function treasuryInputToken(
        uint256 treasuryId
    ) external view returns (address);
}

contract CommunityPaymentProcessor is ReentrancyGuard {
    using SafeERC20 for IERC20;

    error PaymentProcessor__Unauthorized();
    error PaymentProcessor__InvalidAddress();
    error PaymentProcessor__InvalidAmount();
    error PaymentProcessor__InvalidTreasuryConfiguration();
    error PaymentProcessor__InvalidPercentage();
    error PaymentProcessor__InsufficientReceived();

    address public owner;

    IERC20 public paymentToken;
    IStockTreasury public stockTreasury;

    uint256 public treasuryId;
    address public revenueRecipient;

    event PaymentProcessed(
        address indexed payer,
        uint256 indexed treasuryId,
        uint256 grossAmount,
        uint256 treasuryAllocation,
        uint256 revenueAmount,
        uint256 stockBought
    );

    event ConfigurationUpdated(
        address paymentToken,
        address stockTreasury,
        uint256 treasuryId,
        address revenueRecipient
    );

    event OwnershipTransferred(
        address indexed previousOwner,
        address indexed newOwner
    );

    modifier onlyOwner() {
         _onlyOwner();
         _;
     }
 
     function _onlyOwner() view internal {
         if (msg.sender != owner) {
             revert PaymentProcessor__Unauthorized();
         }
     }

    constructor(
        address paymentToken_,
        address stockTreasury_,
        uint256 treasuryId_,
        address revenueRecipient_
    ) {
        if (
            paymentToken_ == address(0) ||
            stockTreasury_ == address(0) ||
            revenueRecipient_ == address(0) ||
            paymentToken_.code.length == 0 ||
            stockTreasury_.code.length == 0
        ) {
            revert PaymentProcessor__InvalidAddress();
        }

        owner = msg.sender;

        paymentToken = IERC20(paymentToken_);
        stockTreasury = IStockTreasury(stockTreasury_);
        treasuryId = treasuryId_;
        revenueRecipient = revenueRecipient_;

        emit OwnershipTransferred(address(0), msg.sender);

        emit ConfigurationUpdated(
            paymentToken_,
            stockTreasury_,
            treasuryId_,
            revenueRecipient_
        );
    }

    // -------------------------------------------------------
    // PAYMENT
    // -------------------------------------------------------

    /*
        User approves this payment processor, NOT StockTreasury.

        The payment processor receives the payment, authorizes
        StockTreasury to pull its allocation, and forwards the
        remaining amount to the revenue recipient.
    */

    function pay(
        uint256 amount
    ) external nonReentrant returns (uint256 stockBought) {
        if (amount == 0) {
            revert PaymentProcessor__InvalidAmount();
        }

        if (
            stockTreasury.treasuryInputToken(treasuryId) !=
            address(paymentToken)
        ) {
            revert PaymentProcessor__InvalidTreasuryConfiguration();
        }

        uint256 percentage =
            stockTreasury.treasuryBuyPercentage(treasuryId);

        if (percentage == 0 || percentage > 100) {
            revert PaymentProcessor__InvalidPercentage();
        }

        // Receive payment from user.
        uint256 balanceBefore =
            paymentToken.balanceOf(address(this));

        paymentToken.safeTransferFrom(
            msg.sender,
            address(this),
            amount
        );

        uint256 actualReceived =
            paymentToken.balanceOf(address(this)) -
            balanceBefore;

        if (actualReceived == 0) {
            revert PaymentProcessor__InsufficientReceived();
        }

        // Match StockTreasury's allocation calculation.
        uint256 treasuryAllocation =
            Math.mulDiv(
                actualReceived,
                percentage,
                100,
                Math.Rounding.Ceil
            );

        if (treasuryAllocation == 0) {
            revert PaymentProcessor__InvalidAmount();
        }

        uint256 revenueAmount =
            actualReceived - treasuryAllocation;

        // Approve StockTreasury to pull its allocation.
        paymentToken.forceApprove(
            address(stockTreasury),
            treasuryAllocation
        );

        // StockTreasury pulls the allocation and buys stock.
        stockBought = stockTreasury.depositAndBuyStock(
            treasuryId,
            actualReceived
        );

        // Clear the allowance after execution.
        paymentToken.forceApprove(
            address(stockTreasury),
            0
        );

        // Send the remaining payment to the app's recipient.
        if (revenueAmount > 0) {
            paymentToken.safeTransfer(
                revenueRecipient,
                revenueAmount
            );
        }

        emit PaymentProcessed(
            msg.sender,
            treasuryId,
            actualReceived,
            treasuryAllocation,
            revenueAmount,
            stockBought
        );
    }

    // -------------------------------------------------------
    // CONFIGURATION
    // -------------------------------------------------------

    function updateConfiguration(
        address paymentToken_,
        address stockTreasury_,
        uint256 treasuryId_,
        address revenueRecipient_
    ) external onlyOwner {
        if (
            paymentToken_ == address(0) ||
            stockTreasury_ == address(0) ||
            revenueRecipient_ == address(0) ||
            paymentToken_.code.length == 0 ||
            stockTreasury_.code.length == 0
        ) {
            revert PaymentProcessor__InvalidAddress();
        }

        paymentToken = IERC20(paymentToken_);
        stockTreasury = IStockTreasury(stockTreasury_);
        treasuryId = treasuryId_;
        revenueRecipient = revenueRecipient_;

        emit ConfigurationUpdated(
            paymentToken_,
            stockTreasury_,
            treasuryId_,
            revenueRecipient_
        );
    }

    function setRevenueRecipient(
        address recipient
    ) external onlyOwner {
        if (recipient == address(0)) {
            revert PaymentProcessor__InvalidAddress();
        }

        revenueRecipient = recipient;
    }

    function transferOwnership(
        address newOwner
    ) external onlyOwner {
        if (newOwner == address(0)) {
            revert PaymentProcessor__InvalidAddress();
        }

        emit OwnershipTransferred(owner, newOwner);

        owner = newOwner;
    }

    // -------------------------------------------------------
    // RECOVERY
    // -------------------------------------------------------

    function recoverToken(
        address token,
        address recipient,
        uint256 amount
    ) external onlyOwner nonReentrant {
        if (
            token == address(0) ||
            recipient == address(0)
        ) {
            revert PaymentProcessor__InvalidAddress();
        }

        IERC20(token).safeTransfer(recipient, amount);
    }

    /// @notice Allows the owner to recover tokens accidentally stuck in the payment processor.
    /// @param token The ERC20 token to withdraw.
    /// @param amount The amount of tokens to withdraw.
    /// @param recipient The address that will receive the recovered tokens.
    function emergencyWithdrawer(
        IERC20 token,
        uint256 amount,
        address recipient
    ) external onlyOwner nonReentrant {
        if (recipient == address(0)) {
            revert PaymentProcessor__InvalidAddress();
        }
        token.safeTransfer(recipient, amount);
    }
}