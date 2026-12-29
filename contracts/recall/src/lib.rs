//! Recall: revoke many permissions with one owner authorization.
//!
//! The contract stores nothing, holds no funds and has no admin. It can only
//! reduce access: it sets token allowances to zero and removes smart-account
//! context rules.
#![no_std]

use soroban_sdk::{
    contract, contractclient, contracterror, contractimpl, contracttype, symbol_short,
    token::TokenClient, Address, Env, String, Symbol, TryFromVal, Val, Vec,
};

/// Upper bound on one batch. Provisional until measured against network limits.
pub const MAX_ITEMS: u32 = 20;

/// The part of the OpenZeppelin smart-account interface that Recall calls.
#[contractclient(name = "SmartAccountClient")]
pub trait SmartAccount {
    fn remove_context_rule(e: Env, context_rule_id: u32);
    fn get_context_rule(e: Env, context_rule_id: u32) -> ContextRule;
}

/// Mirror of the OpenZeppelin `ContextRule`. Fields Recall does not interpret
/// stay as raw values, so new signer or context variants still decode.
#[contracttype]
#[derive(Clone, Debug)]
pub struct ContextRule {
    pub id: u32,
    pub context_type: Vec<Val>,
    pub name: String,
    pub signers: Vec<Val>,
    pub signer_ids: Vec<u32>,
    pub policies: Vec<Address>,
    pub policy_ids: Vec<u32>,
    pub valid_until: Option<u32>,
}

/// One permission to take back.
#[contracttype]
#[derive(Clone, Debug, PartialEq)]
pub enum Item {
    /// `(token, spender)`: set the spender's allowance to zero.
    Allowance(Address, Address),
    /// Remove this context rule from the owner, which must be a smart account.
    ///
    /// Only whole rules can be removed. Dropping a single policy or signer
    /// could leave the remaining signers with more power than before.
    Rule(u32),
}

/// What happened to the item at the same position in the request.
#[contracttype]
#[derive(Clone, Copy, Debug, PartialEq)]
#[repr(u32)]
pub enum Outcome {
    Revoked = 0,
    Failed = 1,
}

#[contracterror]
#[derive(Clone, Copy, Debug, PartialEq)]
#[repr(u32)]
pub enum Error {
    EmptyBatch = 1,
    BatchTooLarge = 2,
    /// Removing rules requires naming the rule that must survive.
    KeepRuleRequired = 3,
    /// The rule to keep is also in the list of rules to remove.
    KeepRuleListed = 4,
    /// The rule to keep is missing, expires, or cannot administer the account.
    KeepRuleUnusable = 5,
}

#[contract]
pub struct Recall;

#[contractimpl]
impl Recall {
    /// Revokes every item, in order, and reports an outcome for each.
    ///
    /// The owner is authorized here first so that all nested revocations sit
    /// in one authorization tree and need one signature. A failing item does
    /// not undo the others, so callers must read the returned outcomes.
    ///
    /// When any rule is removed, `keep_rule` must name a permanent rule that can
    /// still administer the account. This prevents an owner from removing their
    /// last way in. Callers should pass the rule the owner is signing with.
    pub fn recall(
        e: Env,
        owner: Address,
        items: Vec<Item>,
        keep_rule: Option<u32>,
    ) -> Result<Vec<Outcome>, Error> {
        if items.is_empty() {
            return Err(Error::EmptyBatch);
        }
        if items.len() > MAX_ITEMS {
            return Err(Error::BatchTooLarge);
        }
        owner.require_auth();
        check_kept_rule(&e, &owner, &items, keep_rule)?;

        let mut outcomes = Vec::new(&e);
        for item in items.iter() {
            let revoked = match item {
                Item::Allowance(token, spender) => matches!(
                    TokenClient::new(&e, &token).try_approve(&owner, &spender, &0, &0),
                    Ok(Ok(()))
                ),
                Item::Rule(id) => matches!(
                    SmartAccountClient::new(&e, &owner).try_remove_context_rule(&id),
                    Ok(Ok(()))
                ),
            };
            outcomes.push_back(if revoked {
                Outcome::Revoked
            } else {
                Outcome::Failed
            });
        }
        Ok(outcomes)
    }
}

fn check_kept_rule(
    e: &Env,
    owner: &Address,
    items: &Vec<Item>,
    keep_rule: Option<u32>,
) -> Result<(), Error> {
    if !items.iter().any(|i| matches!(i, Item::Rule(_))) {
        return Ok(());
    }
    let keep = keep_rule.ok_or(Error::KeepRuleRequired)?;
    if items.contains(Item::Rule(keep)) {
        return Err(Error::KeepRuleListed);
    }
    match SmartAccountClient::new(e, owner).try_get_context_rule(&keep) {
        Ok(Ok(rule))
            if rule.valid_until.is_none() && can_administer(e, owner, &rule.context_type) =>
        {
            Ok(())
        }
        _ => Err(Error::KeepRuleUnusable),
    }
}

/// True for a `Default` rule, or a `CallContract` rule for the account itself.
fn can_administer(e: &Env, owner: &Address, context_type: &Vec<Val>) -> bool {
    let Some(Ok(kind)) = context_type.get(0).map(|v| Symbol::try_from_val(e, &v)) else {
        return false;
    };
    if kind == symbol_short!("Default") {
        return true;
    }
    kind == Symbol::new(e, "CallContract")
        && matches!(
            context_type.get(1).map(|v| Address::try_from_val(e, &v)),
            Some(Ok(target)) if target == *owner
        )
}

#[cfg(test)]
mod test;
