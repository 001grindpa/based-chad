// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import { Script } from "forge-std/Script.sol";
import { StockTreasury } from "../src/Treasury.sol";
import { CommunityPaymentProcessor } from "../src/PaymentProcessor.sol";

contract DeployStockTreasury is Script {
    StockTreasury stockTreasury; 
    CommunityPaymentProcessor processor;

    function run() external returns(StockTreasury) {
        vm.startBroadcast();
        stockTreasury = new StockTreasury(/**vm.envAddress("STOCK_TOKEN")**/
            0xb200000000000000000000C2e324d24d7eEcd1fb,
            3000
            /**uint24(vm.envUint("UNISWAP_V3_POOL_FEE"))**/
        );
        processor = new CommunityPaymentProcessor(0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913, address(stockTreasury), 0, 0xa638985221c7074a1418aa952664860152c161a3);
        vm.stopBroadcast();

        return stockTreasury;
    }
}