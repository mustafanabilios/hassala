// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";

/**
 * @title  Hassala (حصّالة) — a non-custodial savings lock
 * @notice Each saver locks their own funds in a "hassala" (piggy bank) that can only be
 *         opened when its rules are met: a date, a target amount, or both.
 *
 * Security model
 *  - No owner, no admin, no pause, no upgrade, no proxy. Nobody — including the deployer —
 *    can move a saver's funds or change the rules after deployment.
 *  - Supported tokens and the fee are fixed forever in the constructor. The fee is capped at 1%.
 *  - Lock rules can only be made STRICTER after creation (later date, higher target), never looser.
 *  - Optional emergency exit: a cooling-off delay chosen at creation (1–365 days), never a penalty.
 *  - Optional beneficiary: may claim only AFTER the vault is unlocked by its own rules AND the
 *    saver has been inactive for a long period (≥ 365 days). It can never bypass the lock.
 *  - Fees are pulled by the fee recipient, never pushed, so the recipient can never block withdrawals.
 *  - Checks-Effects-Interactions + ReentrancyGuard on every function that moves value.
 *  - Token deposits are accounted by actual balance change (safe against fee-on-transfer tokens).
 */
contract Hassala is ReentrancyGuard {
    using SafeERC20 for IERC20;

    // ─────────────────────────────── Constants ───────────────────────────────

    /// @notice Sentinel address used for the chain's native coin (ETH on Arbitrum).
    address public constant NATIVE = address(0);

    uint256 public constant BPS = 10_000;
    uint256 public constant MAX_FEE_BPS = 100; // 1%

    uint256 public constant MAX_LOCK_DURATION = 30 * 365 days;
    uint256 public constant MIN_EMERGENCY_DELAY = 1 days;
    uint256 public constant MAX_EMERGENCY_DELAY = 365 days;
    uint256 public constant MIN_INACTIVITY = 365 days;
    uint256 public constant MAX_INACTIVITY = 10 * 365 days;

    // ─────────────────────────────── Types ───────────────────────────────

    struct Vault {
        address owner;
        address token; // NATIVE (address(0)) for ETH
        uint256 balance;
        uint256 target; // 0 = no amount condition
        uint64 unlockTime; // 0 = no time condition
        uint64 emergencyRequestedAt; // 0 = not requested
        uint32 emergencyDelay; // 0 = emergency exit disabled forever
        bool requireBoth; // true: time AND target; false: time OR target
        bool closed;
        address beneficiary; // address(0) = none
        uint64 inactivityPeriod;
        uint64 lastActivity; // last owner action
    }

    struct CreateParams {
        address token;
        uint256 amount; // initial deposit (may be 0)
        uint64 unlockTime;
        uint256 target;
        bool requireBoth;
        uint32 emergencyDelay;
        address beneficiary;
        uint64 inactivityPeriod;
    }

    // ─────────────────────────────── Storage ───────────────────────────────

    uint256 public immutable feeBps;
    address public immutable feeRecipient;

    mapping(address token => bool) public isSupportedToken;
    address[] private _supportedTokens;

    Vault[] private _vaults;
    mapping(address owner => uint256[]) private _vaultsOf;

    /// @notice Sum of balances of all open vaults, per token.
    mapping(address token => uint256) public totalLocked;
    /// @notice Fees accrued and not yet claimed, per token.
    mapping(address token => uint256) public feesAccrued;

    // ─────────────────────────────── Events ───────────────────────────────

    event VaultCreated(
        uint256 indexed id,
        address indexed owner,
        address indexed token,
        uint64 unlockTime,
        uint256 target,
        bool requireBoth,
        uint32 emergencyDelay
    );
    event Deposited(uint256 indexed id, address indexed from, uint256 amount, uint256 newBalance);
    event Withdrawn(uint256 indexed id, address indexed to, uint256 amount, uint256 fee, bool viaEmergency);
    event BeneficiaryClaimed(uint256 indexed id, address indexed beneficiary, address to, uint256 amount, uint256 fee);
    event UnlockTimeExtended(uint256 indexed id, uint64 newUnlockTime);
    event TargetIncreased(uint256 indexed id, uint256 newTarget);
    event EmergencyRequested(uint256 indexed id, uint64 availableAt);
    event EmergencyCancelled(uint256 indexed id);
    event BeneficiaryUpdated(uint256 indexed id, address beneficiary, uint64 inactivityPeriod);
    event Pinged(uint256 indexed id);
    event FeesClaimed(address indexed token, address indexed to, uint256 amount);

    // ─────────────────────────────── Errors ───────────────────────────────

    error InvalidToken();
    error InvalidFee();
    error InvalidUnlockTime();
    error InvalidTarget();
    error NoUnlockCondition();
    error InvalidEmergencyDelay();
    error InvalidBeneficiary();
    error InvalidAmount();
    error InvalidRecipient();
    error UnknownVault();
    error NotVaultOwner();
    error NotBeneficiary();
    error VaultClosed();
    error StillLocked();
    error EmergencyDisabled();
    error EmergencyAlreadyRequested();
    error EmergencyNotRequested();
    error OwnerStillActive();
    error NotFeeRecipient();
    error NativeTransferFailed();

    // ─────────────────────────────── Constructor ───────────────────────────────

    /// @param tokens        ERC-20 tokens accepted forever (e.g. USDT, USDC). Native ETH is always accepted.
    /// @param feeBps_       Fee on withdrawal in basis points (max 100 = 1%). May be 0.
    /// @param feeRecipient_ Address allowed to claim fees. Required if feeBps_ > 0.
    constructor(address[] memory tokens, uint256 feeBps_, address feeRecipient_) {
        if (feeBps_ > MAX_FEE_BPS) revert InvalidFee();
        if (feeBps_ > 0 && feeRecipient_ == address(0)) revert InvalidFee();
        feeBps = feeBps_;
        feeRecipient = feeRecipient_;

        for (uint256 i = 0; i < tokens.length; ++i) {
            address t = tokens[i];
            if (t == address(0) || t.code.length == 0 || isSupportedToken[t]) revert InvalidToken();
            isSupportedToken[t] = true;
            _supportedTokens.push(t);
        }
    }

    // ─────────────────────────────── Modifiers ───────────────────────────────

    modifier onlyVaultOwner(uint256 id) {
        if (id >= _vaults.length) revert UnknownVault();
        if (_vaults[id].owner != msg.sender) revert NotVaultOwner();
        if (_vaults[id].closed) revert VaultClosed();
        _vaults[id].lastActivity = uint64(block.timestamp);
        _;
    }

    // ─────────────────────────────── Core ───────────────────────────────

    /// @notice Create a new hassala owned by msg.sender, optionally with an initial deposit.
    function createVault(CreateParams calldata p) external payable nonReentrant returns (uint256 id) {
        if (p.token != NATIVE && !isSupportedToken[p.token]) revert InvalidToken();

        if (p.unlockTime != 0) {
            if (p.unlockTime <= block.timestamp || p.unlockTime > block.timestamp + MAX_LOCK_DURATION) {
                revert InvalidUnlockTime();
            }
        }
        if (p.unlockTime == 0 && p.target == 0) revert NoUnlockCondition();
        if (p.requireBoth && (p.unlockTime == 0 || p.target == 0)) revert NoUnlockCondition();

        if (p.emergencyDelay != 0 && (p.emergencyDelay < MIN_EMERGENCY_DELAY || p.emergencyDelay > MAX_EMERGENCY_DELAY))
        {
            revert InvalidEmergencyDelay();
        }
        _validateBeneficiary(p.beneficiary, p.inactivityPeriod);

        id = _vaults.length;
        _vaults.push(
            Vault({
                owner: msg.sender,
                token: p.token,
                balance: 0,
                target: p.target,
                unlockTime: p.unlockTime,
                emergencyRequestedAt: 0,
                emergencyDelay: p.emergencyDelay,
                requireBoth: p.requireBoth,
                closed: false,
                beneficiary: p.beneficiary,
                inactivityPeriod: p.inactivityPeriod,
                lastActivity: uint64(block.timestamp)
            })
        );
        _vaultsOf[msg.sender].push(id);

        emit VaultCreated(id, msg.sender, p.token, p.unlockTime, p.target, p.requireBoth, p.emergencyDelay);

        if (p.token == NATIVE) {
            if (msg.value != p.amount) revert InvalidAmount();
        } else if (msg.value != 0) {
            revert InvalidAmount();
        }
        if (p.amount > 0) _pullDeposit(id, p.amount);
    }

    /// @notice Add funds to an open hassala. Anyone may deposit (e.g. a gift for a child).
    function deposit(uint256 id, uint256 amount) external payable nonReentrant {
        if (id >= _vaults.length) revert UnknownVault();
        Vault storage v = _vaults[id];
        if (v.closed) revert VaultClosed();
        if (amount == 0) revert InvalidAmount();
        if (v.token == NATIVE) {
            if (msg.value != amount) revert InvalidAmount();
        } else if (msg.value != 0) {
            revert InvalidAmount();
        }
        if (msg.sender == v.owner) v.lastActivity = uint64(block.timestamp);
        _pullDeposit(id, amount);
    }

    /// @notice Open the hassala and send the whole balance (minus fee) to `to`.
    /// @dev Allowed when the vault's own rules are met, or after a completed emergency cooling-off.
    function withdraw(uint256 id, address to) external nonReentrant onlyVaultOwner(id) {
        if (to == address(0)) revert InvalidRecipient();
        Vault storage v = _vaults[id];
        bool unlocked = _isUnlocked(v);
        bool viaEmergency = false;
        if (!unlocked) {
            if (!_emergencyReady(v)) revert StillLocked();
            viaEmergency = true;
        }
        (uint256 amount, uint256 fee) = _close(v);
        emit Withdrawn(id, to, amount, fee, viaEmergency);
        _send(v.token, to, amount);
    }

    // ─────────────────────────────── Make rules stricter ───────────────────────────────

    /// @notice Push the unlock date later. Only possible if the vault already has a date condition.
    function extendUnlockTime(uint256 id, uint64 newUnlockTime) external onlyVaultOwner(id) {
        Vault storage v = _vaults[id];
        if (v.unlockTime == 0 || newUnlockTime <= v.unlockTime) revert InvalidUnlockTime();
        if (newUnlockTime > block.timestamp + MAX_LOCK_DURATION) revert InvalidUnlockTime();
        v.unlockTime = newUnlockTime;
        emit UnlockTimeExtended(id, newUnlockTime);
    }

    /// @notice Raise the target amount. Only possible if the vault already has a target.
    function increaseTarget(uint256 id, uint256 newTarget) external onlyVaultOwner(id) {
        Vault storage v = _vaults[id];
        if (v.target == 0 || newTarget <= v.target) revert InvalidTarget();
        v.target = newTarget;
        emit TargetIncreased(id, newTarget);
    }

    // ─────────────────────────────── Emergency (cooling-off) ───────────────────────────────

    /// @notice Start the cooling-off countdown. Funds become withdrawable after `emergencyDelay`.
    function requestEmergencyUnlock(uint256 id) external onlyVaultOwner(id) {
        Vault storage v = _vaults[id];
        if (v.emergencyDelay == 0) revert EmergencyDisabled();
        if (v.emergencyRequestedAt != 0) revert EmergencyAlreadyRequested();
        v.emergencyRequestedAt = uint64(block.timestamp);
        emit EmergencyRequested(id, uint64(block.timestamp) + v.emergencyDelay);
    }

    /// @notice Changed your mind? Cancel the countdown.
    function cancelEmergencyUnlock(uint256 id) external onlyVaultOwner(id) {
        Vault storage v = _vaults[id];
        if (v.emergencyRequestedAt == 0) revert EmergencyNotRequested();
        v.emergencyRequestedAt = 0;
        emit EmergencyCancelled(id);
    }

    // ─────────────────────────────── Beneficiary ───────────────────────────────

    /// @notice Set, change or remove (address(0), 0) the beneficiary.
    function setBeneficiary(uint256 id, address beneficiary, uint64 inactivityPeriod) external onlyVaultOwner(id) {
        _validateBeneficiary(beneficiary, inactivityPeriod);
        Vault storage v = _vaults[id];
        v.beneficiary = beneficiary;
        v.inactivityPeriod = inactivityPeriod;
        emit BeneficiaryUpdated(id, beneficiary, inactivityPeriod);
    }

    /// @notice Proof of life — resets the inactivity clock.
    function ping(uint256 id) external onlyVaultOwner(id) {
        emit Pinged(id);
    }

    /// @notice The beneficiary claims an UNLOCKED vault whose owner has been inactive long enough.
    function claimAsBeneficiary(uint256 id, address to) external nonReentrant {
        if (id >= _vaults.length) revert UnknownVault();
        if (to == address(0)) revert InvalidRecipient();
        Vault storage v = _vaults[id];
        if (v.closed) revert VaultClosed();
        if (v.beneficiary == address(0) || msg.sender != v.beneficiary) revert NotBeneficiary();
        if (!_isUnlocked(v)) revert StillLocked();
        uint256 since = v.lastActivity > v.unlockTime ? v.lastActivity : v.unlockTime;
        if (block.timestamp < since + v.inactivityPeriod) revert OwnerStillActive();

        (uint256 amount, uint256 fee) = _close(v);
        emit BeneficiaryClaimed(id, msg.sender, to, amount, fee);
        _send(v.token, to, amount);
    }

    // ─────────────────────────────── Fees ───────────────────────────────

    function claimFees(address token, address to) external nonReentrant {
        if (msg.sender != feeRecipient) revert NotFeeRecipient();
        if (to == address(0)) revert InvalidRecipient();
        uint256 amount = feesAccrued[token];
        if (amount == 0) revert InvalidAmount();
        feesAccrued[token] = 0;
        emit FeesClaimed(token, to, amount);
        _send(token, to, amount);
    }

    // ─────────────────────────────── Views ───────────────────────────────

    function vaultCount() external view returns (uint256) {
        return _vaults.length;
    }

    function getVault(uint256 id) external view returns (Vault memory) {
        if (id >= _vaults.length) revert UnknownVault();
        return _vaults[id];
    }

    function vaultIdsOf(address owner) external view returns (uint256[] memory) {
        return _vaultsOf[owner];
    }

    function supportedTokens() external view returns (address[] memory) {
        return _supportedTokens;
    }

    function isUnlocked(uint256 id) external view returns (bool) {
        if (id >= _vaults.length) revert UnknownVault();
        return _isUnlocked(_vaults[id]);
    }

    /// @return 0 if withdrawable now (or vault closed), otherwise seconds until the emergency exit opens,
    ///         or type(uint256).max if no countdown is running.
    function emergencyAvailableIn(uint256 id) external view returns (uint256) {
        if (id >= _vaults.length) revert UnknownVault();
        Vault storage v = _vaults[id];
        if (v.closed || _isUnlocked(v) || _emergencyReady(v)) return 0;
        if (v.emergencyRequestedAt == 0) return type(uint256).max;
        return uint256(v.emergencyRequestedAt) + v.emergencyDelay - block.timestamp;
    }

    // ─────────────────────────────── Internal ───────────────────────────────

    function _isUnlocked(Vault storage v) internal view returns (bool) {
        bool timeOk = v.unlockTime != 0 && block.timestamp >= v.unlockTime;
        bool targetOk = v.target != 0 && v.balance >= v.target;
        return v.requireBoth ? (timeOk && targetOk) : (timeOk || targetOk);
    }

    function _emergencyReady(Vault storage v) internal view returns (bool) {
        return v.emergencyRequestedAt != 0 && block.timestamp >= uint256(v.emergencyRequestedAt) + v.emergencyDelay;
    }

    function _validateBeneficiary(address beneficiary, uint64 inactivityPeriod) internal view {
        if (beneficiary == address(0)) {
            if (inactivityPeriod != 0) revert InvalidBeneficiary();
        } else {
            if (beneficiary == msg.sender) revert InvalidBeneficiary();
            if (inactivityPeriod < MIN_INACTIVITY || inactivityPeriod > MAX_INACTIVITY) revert InvalidBeneficiary();
        }
    }

    /// @dev Effects only: zero the vault, book the fee, return net amount to send.
    function _close(Vault storage v) internal returns (uint256 net, uint256 fee) {
        uint256 gross = v.balance;
        v.balance = 0;
        v.closed = true;
        totalLocked[v.token] -= gross;
        fee = (gross * feeBps) / BPS;
        feesAccrued[v.token] += fee;
        net = gross - fee;
    }

    function _pullDeposit(uint256 id, uint256 amount) internal {
        Vault storage v = _vaults[id];
        uint256 received;
        if (v.token == NATIVE) {
            received = amount; // msg.value already checked by caller
        } else {
            IERC20 t = IERC20(v.token);
            uint256 before = t.balanceOf(address(this));
            t.safeTransferFrom(msg.sender, address(this), amount);
            received = t.balanceOf(address(this)) - before;
            // Intentional: reject deposits that delivered nothing (reviewed, see SECURITY.md).
            // slither-disable-next-line incorrect-equality
            if (received == 0) revert InvalidAmount();
        }
        v.balance += received;
        totalLocked[v.token] += received;
        emit Deposited(id, msg.sender, received, v.balance);
    }

    function _send(address token, address to, uint256 amount) internal {
        if (amount == 0) return;
        if (token == NATIVE) {
            // `to` is chosen only by an authenticated owner / beneficiary / fee recipient (reviewed, see SECURITY.md).
            // slither-disable-next-line arbitrary-send-eth,low-level-calls
            (bool ok,) = payable(to).call{value: amount}("");
            if (!ok) revert NativeTransferFailed();
        } else {
            IERC20(token).safeTransfer(to, amount);
        }
    }
}
