// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

contract DailyCheckIn {
    error AlreadyCheckedIn(address user, uint256 day);
    
    struct IsChecked {
        uint256 yes;
        uint256 no;
    }

    uint256 public constant CHECK_IN_INTERVAL = 1 days;

    address[] public users;
    mapping(address user => IsChecked checker) public userToStatus;
    mapping(address => uint256) public userToDaysActive;
    mapping(address => uint256) public lastCheckInDay;
    mapping(address => uint256) public currentStreak;
    mapping(address => uint256) public longestStreak;
    mapping(address => bool) public isRegistered;

    event CheckedIn(
        address indexed user,
        uint256 indexed day,
        uint256 daysActive,
        uint256 streak
    );

    function checkIn() external returns (bool) {
        uint256 today = block.timestamp / CHECK_IN_INTERVAL;
        bool wasRegistered = isRegistered[msg.sender];

        if (wasRegistered && lastCheckInDay[msg.sender] == today) {
            revert AlreadyCheckedIn(msg.sender, today);
        }

        uint256 previousDay = lastCheckInDay[msg.sender];
        if (!wasRegistered) {
            users.push(msg.sender);
            isRegistered[msg.sender] = true;
            currentStreak[msg.sender] = 1;
        } else if (today == previousDay + 1) {
            currentStreak[msg.sender] += 1;
        } else {
            currentStreak[msg.sender] = 1;
        }

        lastCheckInDay[msg.sender] = today;
        userToDaysActive[msg.sender] += 1;
        userToStatus[msg.sender].yes = userToDaysActive[msg.sender];

        if (wasRegistered && today > previousDay + 1) {
            userToStatus[msg.sender].no += today - previousDay - 1;
        }

        if (currentStreak[msg.sender] > longestStreak[msg.sender]) {
            longestStreak[msg.sender] = currentStreak[msg.sender];
        }

        emit CheckedIn(
            msg.sender,
            today,
            userToDaysActive[msg.sender],
            currentStreak[msg.sender]
        );
        return true;
    }

    function hasCheckedIn(address user) public view returns (bool) {
        return isRegistered[user]
            && lastCheckInDay[user] == block.timestamp / CHECK_IN_INTERVAL;
    }

    function getUserCount() public view returns (uint256) {
        return users.length;
    }

    function getUsers() public view returns (address[] memory) {
        return users;
    }

    function getCurrentStreak(address user) public view returns (uint256) {
        return currentStreak[user];
    }

    function getLongestStreak(address user) public view returns (uint256) {
        return longestStreak[user];
    }
}