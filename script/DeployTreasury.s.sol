// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import { Script } from "forge-std/Script.sol";
import { StockTreasury } from "../src/Treasury.sol";

contract DeployStockTreasury is Script {
    StockTreasury stockTreasury; 

    function run() external returns(StockTreasury) {
        vm.startBroadcast();
        stockTreasury = new StockTreasury(
            vm.envAddress("STOCK_TOKEN"),
            uint24(vm.envUint("UNISWAP_V3_POOL_FEE"))
        );
        vm.stopBroadcast();

        return stockTreasury;
    }
}