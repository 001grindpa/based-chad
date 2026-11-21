// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import { Script } from "forge-std/Script.sol";
import { SafeCast } from "@openzeppelin/contracts/utils/math/SafeCast.sol";
import { StockTreasury } from "../src/Treasury.sol";
import { CommunityPaymentProcessor } from "../src/PaymentProcessor.sol";

contract DeployStockTreasury is Script {
    address private constant USDC =
        0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913;

    StockTreasury stockTreasury;
    CommunityPaymentProcessor processor;

    function run() external returns (StockTreasury, CommunityPaymentProcessor) {
        address stockToken = vm.envAddress("STOCK_TOKEN");
        uint24 poolFee = SafeCast.toUint24(
            vm.envUint("UNISWAP_V3_POOL_FEE")
        );
        uint256 buyPercentage = vm.envUint("TREASURY_BUY_PERCENTAGE");
        address revenueRecipient = vm.envAddress("REVENUE_RECIPIENT");

        vm.startBroadcast();
        stockTreasury = new StockTreasury(
            stockToken,
            poolFee
        );
        uint256 treasuryId = stockTreasury.createTreasury();
        stockTreasury.setTreasuryInputToken(
            treasuryId,
            USDC,
            0
        );
        stockTreasury.setTreasuryBuyPercentage(
            treasuryId,
            buyPercentage
        );
        processor = new CommunityPaymentProcessor(
            USDC,
            address(stockTreasury),
            treasuryId,
            revenueRecipient
        );
        stockTreasury.setTreasuryPaymentProcessor(
            treasuryId,
            address(processor)
        );
        vm.stopBroadcast();

        return (stockTreasury, processor);
    }
}