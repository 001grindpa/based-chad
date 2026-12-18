// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import {Test} from "forge-std/Test.sol";
import {DailyCheckIn} from "../src/CheckIn.sol";

contract DailyCheckInTest is Test {
    DailyCheckIn private checkIn;
    address private alice = makeAddr("alice");
    address private bob = makeAddr("bob");

    function setUp() public {
        checkIn = new DailyCheckIn();
    }

    function testFirstCheckInRegistersUserAndReturnsTrue() public {
        vm.prank(alice);
        assertTrue(checkIn.checkIn());

        assertEq(checkIn.getUserCount(), 1);
        assertEq(checkIn.users(0), alice);
        assertEq(checkIn.userToDaysActive(alice), 1);
        assertEq(checkIn.hasCheckedIn(alice), true);
        assertEq(checkIn.currentStreak(alice), 1);
        assertEq(checkIn.longestStreak(alice), 1);
    }

    function testCannotCheckInTwiceInSameDay() public {
        vm.prank(alice);
        checkIn.checkIn();

        uint256 today = block.timestamp / checkIn.CHECK_IN_INTERVAL();
        vm.expectRevert(
            abi.encodeWithSelector(
                DailyCheckIn.AlreadyCheckedIn.selector,
                alice,
                today
            )
        );
        vm.prank(alice);
        checkIn.checkIn();
    }

    function testConsecutiveDaysIncreaseStreakAndResetAfterGap() public {
        vm.prank(alice);
        checkIn.checkIn();

        vm.warp(block.timestamp + 1 days);
        vm.prank(alice);
        checkIn.checkIn();

        assertEq(checkIn.currentStreak(alice), 2);
        assertEq(checkIn.longestStreak(alice), 2);
        assertEq(checkIn.userToDaysActive(alice), 2);

        vm.warp(block.timestamp + 3 days);
        vm.prank(alice);
        checkIn.checkIn();

        assertEq(checkIn.currentStreak(alice), 1);
        assertEq(checkIn.longestStreak(alice), 2);
        assertEq(checkIn.userToDaysActive(alice), 3);
        (uint256 yes, uint256 no) = checkIn.userToStatus(alice);
        assertEq(yes, 3);
        assertEq(no, 2);
    }

    function testDifferentUsersCanCheckInIndependently() public {
        vm.prank(alice);
        checkIn.checkIn();
        vm.prank(bob);
        checkIn.checkIn();

        address[] memory users = checkIn.getUsers();
        assertEq(users.length, 2);
        assertEq(users[0], alice);
        assertEq(users[1], bob);
    }

    function testHasCheckedInIsFalseOnNewDay() public {
        vm.prank(alice);
        checkIn.checkIn();
        assertTrue(checkIn.hasCheckedIn(alice));

        vm.warp(block.timestamp + 1 days);
        assertFalse(checkIn.hasCheckedIn(alice));
    }
}