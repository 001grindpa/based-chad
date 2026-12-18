// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import {Script} from "forge-std/Script.sol";
import {DailyCheckIn} from "../src/CheckIn.sol";

contract DeployDailyCheckIn is Script {
    function run() external returns (DailyCheckIn checkIn) {
        vm.startBroadcast();
        checkIn = new DailyCheckIn();
        vm.stopBroadcast();
    }
}