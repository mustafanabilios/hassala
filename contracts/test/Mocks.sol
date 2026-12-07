// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

// TEST-ONLY CONTRACTS. Never deploy to mainnet.

import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";

interface IHassala {
    function withdraw(uint256 id, address to) external;
    function deposit(uint256 id, uint256 amount) external payable;
}

/// @notice Freely mintable token with configurable decimals (stands in for USDT on testnet).
contract MockERC20 is ERC20 {
    uint8 private immutable _dec;

    constructor(string memory name_, string memory symbol_, uint8 decimals_) ERC20(name_, symbol_) {
        _dec = decimals_;
    }

    function decimals() public view override returns (uint8) {
        return _dec;
    }

    function mint(address to, uint256 amount) external {
        _mint(to, amount);
    }
}

/// @notice Takes a 1% fee on every transfer — checks balance-delta accounting.
contract FeeOnTransferToken is ERC20 {
    constructor() ERC20("Fee Token", "FEE") {}

    function mint(address to, uint256 amount) external {
        _mint(to, amount);
    }

    function _update(address from, address to, uint256 value) internal override {
        if (from != address(0) && to != address(0)) {
            uint256 fee = value / 100;
            super._update(from, address(0xdead), fee);
            super._update(from, to, value - fee);
        } else {
            super._update(from, to, value);
        }
    }
}

/// @notice USDT-style token: transfer/transferFrom return nothing.
contract NoReturnToken {
    mapping(address => uint256) public balanceOf;
    mapping(address => mapping(address => uint256)) public allowance;

    function mint(address to, uint256 amount) external {
        balanceOf[to] += amount;
    }

    function approve(address spender, uint256 amount) external {
        allowance[msg.sender][spender] = amount;
    }

    function transfer(address to, uint256 amount) external {
        balanceOf[msg.sender] -= amount;
        balanceOf[to] += amount;
    }

    function transferFrom(address from, address to, uint256 amount) external {
        allowance[from][msg.sender] -= amount;
        balanceOf[from] -= amount;
        balanceOf[to] += amount;
    }
}

/// @notice Contract that refuses ETH.
contract RejectEther {
    receive() external payable {
        revert("no ETH");
    }
}

/// @notice Owns a vault and tries to re-enter withdraw when it receives ETH.
contract ReentrantOwner {
    IHassala public immutable hassala;
    uint256 public vaultId;
    bool public attacked;
    bool public reentrySucceeded;

    constructor(address h) {
        hassala = IHassala(h);
    }

    function call(address target, bytes calldata data) external payable returns (bytes memory) {
        (bool ok, bytes memory ret) = target.call{value: msg.value}(data);
        require(ok, "call failed");
        return ret;
    }

    function setVault(uint256 id) external {
        vaultId = id;
    }

    receive() external payable {
        if (!attacked) {
            attacked = true;
            try hassala.withdraw(vaultId, address(this)) {
                reentrySucceeded = true;
            } catch {}
        }
    }
}
