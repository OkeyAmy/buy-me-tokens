#![no_std]

use soroban_sdk::{
    contract, contracterror, contractimpl, contracttype, symbol_short, Address, BytesN, Env,
    Symbol, Vec,
};

const MAX_FEE_BPS: u32 = 2_000; // 20% hard cap
const BPS_DENOM: i128 = 10_000;

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq, PartialOrd, Ord)]
#[repr(u32)]
pub enum StuffError {
    AlreadyInitialized = 1,
    NotInitialized = 2,
    InvalidFeeBps = 3,
    InvalidAmount = 4,
    InvalidQuantity = 5,
    DuplicateTip = 6,
    DuplicateGoal = 7,
    GoalNotFound = 8,
    GoalMismatch = 9,
    EmptyRecipients = 10,
    InvalidWeights = 11,
    DuplicateWithdrawal = 12,
    InsufficientBalance = 13,
    InvalidFee = 14,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Config {
    pub admin: Address,
    pub treasury: Address,
    pub fee_bps: u32,
    pub asset: Address,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct TipReceipt {
    pub tip_id: BytesN<32>,
    pub creator_handle_hash: BytesN<32>,
    pub supporter: Address,
    pub treat_kind: Symbol,
    pub quantity: u32,
    pub gross_amount: i128,
    pub fee_amount: i128,
    pub net_amount: i128,
    pub asset_symbol: Symbol,
    pub goal_id: Option<BytesN<32>>,
    pub ledger_timestamp: u64,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct SplitShare {
    pub creator_handle_hash: BytesN<32>,
    pub weight: u32,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct SplitAllocation {
    pub creator_handle_hash: BytesN<32>,
    pub gross_amount: i128,
    pub fee_amount: i128,
    pub net_amount: i128,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct GroupReceipt {
    pub tip_id: BytesN<32>,
    pub supporter: Address,
    pub total_amount: i128,
    pub total_fee: i128,
    pub asset_symbol: Symbol,
    pub allocations: Vec<SplitAllocation>,
    pub ledger_timestamp: u64,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct GoalRecord {
    pub goal_id: BytesN<32>,
    pub creator_handle_hash: BytesN<32>,
    pub target_amount: i128,
    pub raised_amount: i128,
    pub tip_count: u32,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct WithdrawalReceipt {
    pub withdrawal_id: BytesN<32>,
    pub creator_handle_hash: BytesN<32>,
    pub destination: Address,
    pub gross_amount: i128,
    pub network_fee: i128,
    pub net_payout: i128,
    pub asset_symbol: Symbol,
    pub ledger_timestamp: u64,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct CreatorStats {
    pub balance: i128,
    pub total_received: i128,
    pub total_withdrawn: i128,
    pub tip_count: u32,
}

#[contracttype]
#[derive(Clone)]
enum DataKey {
    Config,
    PlatformFees,
    CreatorWallet(BytesN<32>),
    CreatorStats(BytesN<32>),
    TreatCount(BytesN<32>, Symbol),
    Tip(BytesN<32>),
    GroupTip(BytesN<32>),
    Goal(BytesN<32>),
    Withdrawal(BytesN<32>),
}

#[contract]
pub struct StuffTipsContract;

fn load_config(env: &Env) -> Result<Config, StuffError> {
    env.storage()
        .instance()
        .get(&DataKey::Config)
        .ok_or(StuffError::NotInitialized)
}

fn load_stats(env: &Env, handle_hash: &BytesN<32>) -> CreatorStats {
    env.storage()
        .persistent()
        .get(&DataKey::CreatorStats(handle_hash.clone()))
        .unwrap_or(CreatorStats {
            balance: 0,
            total_received: 0,
            total_withdrawn: 0,
            tip_count: 0,
        })
}

fn save_stats(env: &Env, handle_hash: &BytesN<32>, stats: &CreatorStats) {
    env.storage()
        .persistent()
        .set(&DataKey::CreatorStats(handle_hash.clone()), stats);
}

fn add_platform_fee(env: &Env, fee: i128) {
    let prev: i128 = env
        .storage()
        .instance()
        .get(&DataKey::PlatformFees)
        .unwrap_or(0);
    env.storage()
        .instance()
        .set(&DataKey::PlatformFees, &(prev + fee));
}

#[contractimpl]
impl StuffTipsContract {
    /// Initialize the Buy Me Tokens tipping & payout ledger contract.
    pub fn initialize(
        env: Env,
        admin: Address,
        treasury: Address,
        fee_bps: u32,
        asset: Address,
    ) -> Result<(), StuffError> {
        if env.storage().instance().has(&DataKey::Config) {
            return Err(StuffError::AlreadyInitialized);
        }
        if fee_bps > MAX_FEE_BPS {
            return Err(StuffError::InvalidFeeBps);
        }
        let cfg = Config {
            admin,
            treasury,
            fee_bps,
            asset,
        };
        env.storage().instance().set(&DataKey::Config, &cfg);
        env.storage().instance().set(&DataKey::PlatformFees, &0i128);
        Ok(())
    }

    /// Update the platform fee in basis points (admin only, max 2000 bps = 20%).
    pub fn set_fee_bps(env: Env, fee_bps: u32) -> Result<(), StuffError> {
        let mut cfg = load_config(&env)?;
        cfg.admin.require_auth();
        if fee_bps > MAX_FEE_BPS {
            return Err(StuffError::InvalidFeeBps);
        }
        cfg.fee_bps = fee_bps;
        env.storage().instance().set(&DataKey::Config, &cfg);
        Ok(())
    }

    /// Bind a creator's handle hash to their Stellar payout wallet.
    pub fn register_creator(
        env: Env,
        handle_hash: BytesN<32>,
        payout_wallet: Address,
    ) -> Result<(), StuffError> {
        let _ = load_config(&env)?;
        payout_wallet.require_auth();
        env.storage()
            .persistent()
            .set(&DataKey::CreatorWallet(handle_hash.clone()), &payout_wallet);
        env.events().publish(
            (symbol_short!("creator"), symbol_short!("register")),
            (handle_hash, payout_wallet),
        );
        Ok(())
    }

    /// Create an on-chain funding goal for a creator (amounts in 7-decimal stroops).
    pub fn create_goal(
        env: Env,
        goal_id: BytesN<32>,
        creator_handle_hash: BytesN<32>,
        target_amount: i128,
    ) -> Result<GoalRecord, StuffError> {
        let cfg = load_config(&env)?;
        cfg.admin.require_auth();
        if target_amount <= 0 {
            return Err(StuffError::InvalidAmount);
        }
        let key = DataKey::Goal(goal_id.clone());
        if env.storage().persistent().has(&key) {
            return Err(StuffError::DuplicateGoal);
        }
        let record = GoalRecord {
            goal_id,
            creator_handle_hash,
            target_amount,
            raised_amount: 0,
            tip_count: 0,
        };
        env.storage().persistent().set(&key, &record);
        Ok(record)
    }

    /// Record a verified Stellar treat/tip (e.g. `meat`, `meathouse`, `tokens`, or custom treat).
    /// Amounts are in 7-decimal stroops (1 USDC / 1 XLM = 10_000_000 stroops).
    #[allow(clippy::too_many_arguments)]
    pub fn record_tip(
        env: Env,
        tip_id: BytesN<32>,
        creator_handle_hash: BytesN<32>,
        supporter: Address,
        treat_kind: Symbol,
        quantity: u32,
        amount: i128,
        asset_symbol: Symbol,
        goal_id: Option<BytesN<32>>,
    ) -> Result<TipReceipt, StuffError> {
        let cfg = load_config(&env)?;
        cfg.admin.require_auth();
        if amount <= 0 {
            return Err(StuffError::InvalidAmount);
        }
        if quantity == 0 {
            return Err(StuffError::InvalidQuantity);
        }
        let tip_key = DataKey::Tip(tip_id.clone());
        if env.storage().persistent().has(&tip_key) {
            return Err(StuffError::DuplicateTip);
        }

        let fee_amount = (amount * i128::from(cfg.fee_bps)) / BPS_DENOM;
        let net_amount = amount - fee_amount;

        // Update optional goal progress
        if let Some(ref gid) = goal_id {
            let gkey = DataKey::Goal(gid.clone());
            let mut goal: GoalRecord = env
                .storage()
                .persistent()
                .get(&gkey)
                .ok_or(StuffError::GoalNotFound)?;
            if goal.creator_handle_hash != creator_handle_hash {
                return Err(StuffError::GoalMismatch);
            }
            goal.raised_amount += amount;
            goal.tip_count += 1;
            env.storage().persistent().set(&gkey, &goal);
        }

        // Credit creator stats
        let mut stats = load_stats(&env, &creator_handle_hash);
        stats.balance += net_amount;
        stats.total_received += amount;
        stats.tip_count += 1;
        save_stats(&env, &creator_handle_hash, &stats);

        // Track treat quantity (meat, meathouse, tokens, etc.)
        let treat_key = DataKey::TreatCount(creator_handle_hash.clone(), treat_kind.clone());
        let prev_treats: u64 = env.storage().persistent().get(&treat_key).unwrap_or(0);
        env.storage()
            .persistent()
            .set(&treat_key, &(prev_treats + u64::from(quantity)));

        add_platform_fee(&env, fee_amount);

        let receipt = TipReceipt {
            tip_id,
            creator_handle_hash: creator_handle_hash.clone(),
            supporter,
            treat_kind: treat_kind.clone(),
            quantity,
            gross_amount: amount,
            fee_amount,
            net_amount,
            asset_symbol,
            goal_id,
            ledger_timestamp: env.ledger().timestamp(),
        };
        env.storage().persistent().set(&tip_key, &receipt);

        env.events().publish(
            (symbol_short!("tip"), treat_kind),
            (creator_handle_hash, amount, net_amount),
        );

        Ok(receipt)
    }

    /// Record a group split payment across multiple creators using deterministic integer weights.
    /// Remainder stroops go to the first recipient so parts sum exactly to `total_amount`.
    pub fn record_group_split(
        env: Env,
        tip_id: BytesN<32>,
        supporter: Address,
        recipients: Vec<SplitShare>,
        total_amount: i128,
        asset_symbol: Symbol,
    ) -> Result<GroupReceipt, StuffError> {
        let cfg = load_config(&env)?;
        cfg.admin.require_auth();
        if total_amount <= 0 {
            return Err(StuffError::InvalidAmount);
        }
        if recipients.is_empty() {
            return Err(StuffError::EmptyRecipients);
        }
        let group_key = DataKey::GroupTip(tip_id.clone());
        if env.storage().persistent().has(&group_key) {
            return Err(StuffError::DuplicateTip);
        }

        let mut total_weight: i128 = 0;
        for r in recipients.iter() {
            if r.weight == 0 {
                return Err(StuffError::InvalidWeights);
            }
            total_weight += i128::from(r.weight);
        }
        if total_weight <= 0 {
            return Err(StuffError::InvalidWeights);
        }

        // Calculate gross parts with exact remainder assigned to index 0
        let mut gross_parts: Vec<i128> = Vec::new(&env);
        let mut distributed: i128 = 0;
        for r in recipients.iter() {
            let part = (total_amount * i128::from(r.weight)) / total_weight;
            distributed += part;
            gross_parts.push_back(part);
        }
        let remainder = total_amount - distributed;
        if remainder > 0 {
            let first = gross_parts.get(0).unwrap_or(0) + remainder;
            gross_parts.set(0, first);
        }

        let mut allocations: Vec<SplitAllocation> = Vec::new(&env);
        let mut total_fee: i128 = 0;

        for idx in 0..recipients.len() {
            let r = recipients.get(idx).unwrap();
            let gross = gross_parts.get(idx).unwrap();
            let fee = (gross * i128::from(cfg.fee_bps)) / BPS_DENOM;
            let net = gross - fee;
            total_fee += fee;

            let mut stats = load_stats(&env, &r.creator_handle_hash);
            stats.balance += net;
            stats.total_received += gross;
            stats.tip_count += 1;
            save_stats(&env, &r.creator_handle_hash, &stats);

            allocations.push_back(SplitAllocation {
                creator_handle_hash: r.creator_handle_hash,
                gross_amount: gross,
                fee_amount: fee,
                net_amount: net,
            });
        }

        add_platform_fee(&env, total_fee);

        let receipt = GroupReceipt {
            tip_id: tip_id.clone(),
            supporter,
            total_amount,
            total_fee,
            asset_symbol,
            allocations,
            ledger_timestamp: env.ledger().timestamp(),
        };
        env.storage().persistent().set(&group_key, &receipt);

        env.events().publish(
            (symbol_short!("group"), symbol_short!("split")),
            (tip_id, total_amount, total_fee),
        );

        Ok(receipt)
    }

    /// Record a creator withdrawal receipt and debit the creator's on-chain ledger balance.
    pub fn record_withdrawal(
        env: Env,
        withdrawal_id: BytesN<32>,
        creator_handle_hash: BytesN<32>,
        destination: Address,
        amount: i128,
        fee: i128,
        asset_symbol: Symbol,
    ) -> Result<WithdrawalReceipt, StuffError> {
        let cfg = load_config(&env)?;
        cfg.admin.require_auth();
        if amount <= 0 {
            return Err(StuffError::InvalidAmount);
        }
        if fee < 0 || fee >= amount {
            return Err(StuffError::InvalidFee);
        }
        let wkey = DataKey::Withdrawal(withdrawal_id.clone());
        if env.storage().persistent().has(&wkey) {
            return Err(StuffError::DuplicateWithdrawal);
        }

        let mut stats = load_stats(&env, &creator_handle_hash);
        if stats.balance < amount {
            return Err(StuffError::InsufficientBalance);
        }
        stats.balance -= amount;
        stats.total_withdrawn += amount;
        save_stats(&env, &creator_handle_hash, &stats);

        let net_payout = amount - fee;
        let receipt = WithdrawalReceipt {
            withdrawal_id: withdrawal_id.clone(),
            creator_handle_hash: creator_handle_hash.clone(),
            destination: destination.clone(),
            gross_amount: amount,
            network_fee: fee,
            net_payout,
            asset_symbol,
            ledger_timestamp: env.ledger().timestamp(),
        };
        env.storage().persistent().set(&wkey, &receipt);

        env.events().publish(
            (symbol_short!("withdraw"), symbol_short!("paid")),
            (creator_handle_hash, destination, net_payout),
        );

        Ok(receipt)
    }

    /* --- read-only views ----------------------------------------------------- */

    pub fn get_config(env: Env) -> Result<Config, StuffError> {
        load_config(&env)
    }

    pub fn get_creator_wallet(env: Env, handle_hash: BytesN<32>) -> Option<Address> {
        env.storage()
            .persistent()
            .get(&DataKey::CreatorWallet(handle_hash))
    }

    pub fn get_creator_balance(env: Env, handle_hash: BytesN<32>) -> i128 {
        load_stats(&env, &handle_hash).balance
    }

    pub fn get_creator_stats(env: Env, handle_hash: BytesN<32>) -> CreatorStats {
        load_stats(&env, &handle_hash)
    }

    pub fn get_treat_count(env: Env, handle_hash: BytesN<32>, treat_kind: Symbol) -> u64 {
        env.storage()
            .persistent()
            .get(&DataKey::TreatCount(handle_hash, treat_kind))
            .unwrap_or(0)
    }

    pub fn get_tip(env: Env, tip_id: BytesN<32>) -> Option<TipReceipt> {
        env.storage().persistent().get(&DataKey::Tip(tip_id))
    }

    pub fn get_group_receipt(env: Env, tip_id: BytesN<32>) -> Option<GroupReceipt> {
        env.storage().persistent().get(&DataKey::GroupTip(tip_id))
    }

    pub fn get_goal(env: Env, goal_id: BytesN<32>) -> Option<GoalRecord> {
        env.storage().persistent().get(&DataKey::Goal(goal_id))
    }

    pub fn get_withdrawal(env: Env, withdrawal_id: BytesN<32>) -> Option<WithdrawalReceipt> {
        env.storage()
            .persistent()
            .get(&DataKey::Withdrawal(withdrawal_id))
    }

    pub fn get_platform_fees(env: Env) -> i128 {
        env.storage()
            .instance()
            .get(&DataKey::PlatformFees)
            .unwrap_or(0)
    }
}

#[cfg(test)]
mod test {
    use super::*;
    use soroban_sdk::{testutils::Address as _, Env};

    fn hash(env: &Env, b: u8) -> BytesN<32> {
        BytesN::from_array(env, &[b; 32])
    }

    fn setup() -> (Env, StuffTipsContractClient<'static>, Address, Address, Address) {
        let env = Env::default();
        env.mock_all_auths();
        let contract_id = env.register(StuffTipsContract, ());
        let client = StuffTipsContractClient::new(&env, &contract_id);
        let admin = Address::generate(&env);
        let treasury = Address::generate(&env);
        let asset = Address::generate(&env);
        client.initialize(&admin, &treasury, &500, &asset);
        (env, client, admin, treasury, asset)
    }

    #[test]
    fn initialize_and_update_fee() {
        let (_env, client, admin, treasury, asset) = setup();
        let cfg = client.get_config();
        assert_eq!(cfg.admin, admin);
        assert_eq!(cfg.treasury, treasury);
        assert_eq!(cfg.fee_bps, 500);
        assert_eq!(cfg.asset, asset);

        client.set_fee_bps(&300);
        assert_eq!(client.get_config().fee_bps, 300);

        let err = client.try_set_fee_bps(&2500);
        assert_eq!(err, Err(Ok(StuffError::InvalidFeeBps)));
    }

    #[test]
    fn record_meat_meathouse_and_tokens_tips() {
        let (env, client, _, _, _) = setup();
        let creator = hash(&env, 1);
        let creator_wallet = Address::generate(&env);
        let supporter = Address::generate(&env);

        client.register_creator(&creator, &creator_wallet);
        assert_eq!(client.get_creator_wallet(&creator), Some(creator_wallet));

        // 10 USDC (7 decimals = 100_000_000 stroops) for 2 Meat treats
        let r1 = client.record_tip(
            &hash(&env, 10),
            &creator,
            &supporter,
            &symbol_short!("meat"),
            &2,
            &100_000_000,
            &symbol_short!("USDC"),
            &None,
        );
        assert_eq!(r1.fee_amount, 5_000_000);
        assert_eq!(r1.net_amount, 95_000_000);

        // 20 USDC for 1 Meathouse Stuff platter
        let r2 = client.record_tip(
            &hash(&env, 11),
            &creator,
            &supporter,
            &symbol_short!("meathouse"),
            &1,
            &200_000_000,
            &symbol_short!("USDC"),
            &None,
        );
        assert_eq!(r2.net_amount, 190_000_000);

        // 5 XLM for 5 Tokens
        let r3 = client.record_tip(
            &hash(&env, 12),
            &creator,
            &supporter,
            &symbol_short!("tokens"),
            &5,
            &50_000_000,
            &symbol_short!("XLM"),
            &None,
        );
        assert_eq!(r3.net_amount, 47_500_000);

        assert_eq!(client.get_treat_count(&creator, &symbol_short!("meat")), 2);
        assert_eq!(
            client.get_treat_count(&creator, &symbol_short!("meathouse")),
            1
        );
        assert_eq!(
            client.get_treat_count(&creator, &symbol_short!("tokens")),
            5
        );

        let stats = client.get_creator_stats(&creator);
        assert_eq!(stats.balance, 332_500_000);
        assert_eq!(stats.total_received, 350_000_000);
        assert_eq!(stats.tip_count, 3);
        assert_eq!(client.get_platform_fees(), 17_500_000);

        // Duplicate tip rejected
        let dup = client.try_record_tip(
            &hash(&env, 10),
            &creator,
            &supporter,
            &symbol_short!("meat"),
            &1,
            &10_000_000,
            &symbol_short!("USDC"),
            &None,
        );
        assert_eq!(dup, Err(Ok(StuffError::DuplicateTip)));
    }

    #[test]
    fn goal_tracking_and_mismatch_protection() {
        let (env, client, _, _, _) = setup();
        let creator_a = hash(&env, 2);
        let creator_b = hash(&env, 3);
        let goal_id = hash(&env, 20);
        let supporter = Address::generate(&env);

        let g = client.create_goal(&goal_id, &creator_a, &500_000_000);
        assert_eq!(g.raised_amount, 0);

        client.record_tip(
            &hash(&env, 21),
            &creator_a,
            &supporter,
            &symbol_short!("meathouse"),
            &3,
            &150_000_000,
            &symbol_short!("USDC"),
            &Some(goal_id.clone()),
        );

        let updated = client.get_goal(&goal_id).unwrap();
        assert_eq!(updated.raised_amount, 150_000_000);
        assert_eq!(updated.tip_count, 1);

        let wrong_creator = client.try_record_tip(
            &hash(&env, 22),
            &creator_b,
            &supporter,
            &symbol_short!("meat"),
            &1,
            &10_000_000,
            &symbol_short!("USDC"),
            &Some(goal_id),
        );
        assert_eq!(wrong_creator, Err(Ok(StuffError::GoalMismatch)));
    }

    #[test]
    fn group_split_exact_remainder_and_fees() {
        let (env, client, _, _, _) = setup();
        let c1 = hash(&env, 4);
        let c2 = hash(&env, 5);
        let c3 = hash(&env, 6);
        let supporter = Address::generate(&env);

        let mut recipients = Vec::new(&env);
        recipients.push_back(SplitShare {
            creator_handle_hash: c1.clone(),
            weight: 1,
        });
        recipients.push_back(SplitShare {
            creator_handle_hash: c2.clone(),
            weight: 1,
        });
        recipients.push_back(SplitShare {
            creator_handle_hash: c3.clone(),
            weight: 1,
        });

        // 100 stroops split 3 ways -> 34, 33, 33
        let receipt = client.record_group_split(
            &hash(&env, 30),
            &supporter,
            &recipients,
            &100_000_001,
            &symbol_short!("USDC"),
        );
        assert_eq!(receipt.allocations.len(), 3);
        let a0 = receipt.allocations.get(0).unwrap();
        let a1 = receipt.allocations.get(1).unwrap();
        let a2 = receipt.allocations.get(2).unwrap();
        assert_eq!(a0.gross_amount + a1.gross_amount + a2.gross_amount, 100_000_001);
        assert_eq!(a0.gross_amount, 33_333_335);
        assert_eq!(a1.gross_amount, 33_333_333);
        assert_eq!(a2.gross_amount, 33_333_333);

        assert_eq!(client.get_creator_balance(&c1), a0.net_amount);
        assert_eq!(client.get_creator_balance(&c2), a1.net_amount);
        assert_eq!(client.get_creator_balance(&c3), a2.net_amount);
    }

    #[test]
    fn withdrawal_receipt_and_balance_guard() {
        let (env, client, _, _, _) = setup();
        let creator = hash(&env, 7);
        let supporter = Address::generate(&env);
        let dest = Address::generate(&env);

        client.record_tip(
            &hash(&env, 40),
            &creator,
            &supporter,
            &symbol_short!("tokens"),
            &10,
            &100_000_000,
            &symbol_short!("USDC"),
            &None,
        );
        // Net balance is 95_000_000 stroops (9.5 USDC)

        // Overdraw rejected
        let over = client.try_record_withdrawal(
            &hash(&env, 50),
            &creator,
            &dest,
            &96_000_000,
            &100,
            &symbol_short!("USDC"),
        );
        assert_eq!(over, Err(Ok(StuffError::InsufficientBalance)));

        // Valid withdrawal
        let wr = client.record_withdrawal(
            &hash(&env, 51),
            &creator,
            &dest,
            &50_000_000,
            &100,
            &symbol_short!("USDC"),
        );
        assert_eq!(wr.net_payout, 49_999_900);
        assert_eq!(client.get_creator_balance(&creator), 45_000_000);
        assert_eq!(client.get_withdrawal(&hash(&env, 51)), Some(wr));
    }
}
