extern crate std;

use super::*;
use soroban_sdk::{
    contract, contractimpl, symbol_short,
    testutils::{Address as _, AuthorizedFunction},
    token::{StellarAssetClient, TokenClient},
    vec, Env, IntoVal,
};

/// Rejects every approval, like a paused or broken token.
#[contract]
struct BrokenToken;

#[contractimpl]
impl BrokenToken {
    pub fn approve(_e: Env, _from: Address, _spender: Address, _amount: i128, _until: u32) {
        panic!("broken");
    }
}

/// Minimal stand-in for a smart account, storing whole rules by ID.
#[contract]
struct FakeAccount;

#[contractimpl]
impl FakeAccount {
    pub fn add(e: Env, id: u32, context_type: Vec<Val>, valid_until: Option<u32>) {
        let rule = ContextRule {
            id,
            context_type,
            name: String::from_str(&e, "rule"),
            signers: vec![&e],
            signer_ids: vec![&e],
            policies: vec![&e],
            policy_ids: vec![&e],
            valid_until,
        };
        e.storage().persistent().set(&id, &rule);
    }
    pub fn has(e: Env, id: u32) -> bool {
        e.storage().persistent().has(&id)
    }
    pub fn get_context_rule(e: Env, context_rule_id: u32) -> ContextRule {
        e.storage().persistent().get(&context_rule_id).unwrap()
    }
    pub fn remove_context_rule(e: Env, context_rule_id: u32) {
        e.current_contract_address().require_auth();
        assert!(e.storage().persistent().has(&context_rule_id));
        e.storage().persistent().remove(&context_rule_id);
    }
}

fn default_type(e: &Env) -> Vec<Val> {
    vec![e, symbol_short!("Default").into_val(e)]
}

fn call_type(e: &Env, target: &Address) -> Vec<Val> {
    vec![
        e,
        Symbol::new(e, "CallContract").into_val(e),
        target.into_val(e),
    ]
}

/// An account with owner rule 0 and agent rule 3.
fn account(e: &Env) -> FakeAccountClient<'static> {
    let client = FakeAccountClient::new(e, &e.register(FakeAccount, ()));
    client.add(&0, &default_type(e), &None);
    client.add(&3, &call_type(e, &Address::generate(e)), &None);
    client
}

fn setup() -> (Env, RecallClient<'static>) {
    let e = Env::default();
    e.mock_all_auths();
    let id = e.register(Recall, ());
    let client = RecallClient::new(&e, &id);
    (e, client)
}

fn token_with_allowance(e: &Env, owner: &Address, spender: &Address) -> Address {
    let token = e
        .register_stellar_asset_contract_v2(Address::generate(e))
        .address();
    StellarAssetClient::new(e, &token).mint(owner, &1_000);
    TokenClient::new(e, &token).approve(owner, spender, &500, &1_000);
    token
}

#[test]
fn revokes_many_allowances_under_one_authorization() {
    let (e, client) = setup();
    let (owner, a, b) = (
        Address::generate(&e),
        Address::generate(&e),
        Address::generate(&e),
    );
    let (t1, t2) = (
        token_with_allowance(&e, &owner, &a),
        token_with_allowance(&e, &owner, &b),
    );

    let out = client.recall(
        &owner,
        &vec![
            &e,
            Item::Allowance(t1.clone(), a.clone()),
            Item::Allowance(t2.clone(), b.clone()),
        ],
        &None,
    );

    // Read auths before any other call replaces them.
    let auths = e.auths();
    assert_eq!(auths.len(), 1, "expected a single authorization tree");
    assert_eq!(auths[0].0, owner);
    assert_eq!(auths[0].1.sub_invocations.len(), 2);
    match &auths[0].1.function {
        AuthorizedFunction::Contract((contract, name, _)) => {
            assert_eq!(contract, &client.address);
            assert_eq!(name, &symbol_short!("recall"));
        }
        other => panic!("unexpected root: {other:?}"),
    }

    assert_eq!(out, vec![&e, Outcome::Revoked, Outcome::Revoked]);
    assert_eq!(TokenClient::new(&e, &t1).allowance(&owner, &a), 0);
    assert_eq!(TokenClient::new(&e, &t2).allowance(&owner, &b), 0);
}

#[test]
fn revoked_spender_can_no_longer_spend() {
    let (e, client) = setup();
    let (owner, spender) = (Address::generate(&e), Address::generate(&e));
    let token = token_with_allowance(&e, &owner, &spender);
    let t = TokenClient::new(&e, &token);

    t.transfer_from(&spender, &owner, &spender, &10);
    client.recall(
        &owner,
        &vec![&e, Item::Allowance(token.clone(), spender.clone())],
        &None,
    );

    assert!(t
        .try_transfer_from(&spender, &owner, &spender, &10)
        .is_err());
    assert_eq!(t.balance(&spender), 10);
}

#[test]
fn only_the_named_spender_loses_access() {
    let (e, client) = setup();
    let (owner, bad, good) = (
        Address::generate(&e),
        Address::generate(&e),
        Address::generate(&e),
    );
    let token = token_with_allowance(&e, &owner, &bad);
    let t = TokenClient::new(&e, &token);
    t.approve(&owner, &good, &70, &1_000);

    client.recall(
        &owner,
        &vec![&e, Item::Allowance(token.clone(), bad)],
        &None,
    );

    assert_eq!(t.allowance(&owner, &good), 70);
}

#[test]
fn removes_a_rule_from_the_owner_account() {
    let (e, client) = setup();
    let account = account(&e);

    let out = client.recall(&account.address, &vec![&e, Item::Rule(3)], &Some(0));

    assert_eq!(out, vec![&e, Outcome::Revoked]);
    assert!(!account.has(&3));
    assert!(account.has(&0));
}

#[test]
fn refuses_to_lock_the_owner_out() {
    let (e, client) = setup();
    let account = account(&e);
    let owner = &account.address;
    account.add(&4, &default_type(&e), &Some(5_000));
    let remove_agent = vec![&e, Item::Rule(3)];

    let cases = [
        (vec![&e, Item::Rule(3)], None, Error::KeepRuleRequired),
        (vec![&e, Item::Rule(0)], Some(0), Error::KeepRuleListed),
        // Missing, limited to another contract, and expiring rules.
        (remove_agent.clone(), Some(77), Error::KeepRuleUnusable),
        (vec![&e, Item::Rule(0)], Some(3), Error::KeepRuleUnusable),
        (remove_agent, Some(4), Error::KeepRuleUnusable),
    ];
    for (items, keep, expected) in cases {
        assert_eq!(client.try_recall(owner, &items, &keep), Err(Ok(expected)));
    }
    assert!(account.has(&0) && account.has(&3) && account.has(&4));
}

#[test]
fn accepts_a_kept_rule_scoped_to_the_account_itself() {
    let (e, client) = setup();
    let account = account(&e);
    account.add(&5, &call_type(&e, &account.address), &None);

    client.recall(&account.address, &vec![&e, Item::Rule(0)], &Some(5));

    assert!(!account.has(&0));
}

#[test]
fn a_failing_item_does_not_undo_the_others() {
    let (e, client) = setup();
    let (owner, spender) = (account(&e).address, Address::generate(&e));
    let good = token_with_allowance(&e, &owner, &spender);
    let broken = e.register(BrokenToken, ());

    let out = client.recall(
        &owner,
        &vec![
            &e,
            Item::Allowance(broken, spender.clone()),
            Item::Rule(9),
            Item::Allowance(good.clone(), spender.clone()),
        ],
        &Some(0),
    );

    assert_eq!(
        out,
        vec![&e, Outcome::Failed, Outcome::Failed, Outcome::Revoked]
    );
    assert_eq!(TokenClient::new(&e, &good).allowance(&owner, &spender), 0);
}

#[test]
fn rejects_a_caller_without_the_owners_authorization() {
    let (e, client) = setup();
    let (owner, spender) = (Address::generate(&e), Address::generate(&e));
    let token = token_with_allowance(&e, &owner, &spender);

    e.set_auths(&[]);
    let result = client.try_recall(
        &owner,
        &vec![&e, Item::Allowance(token.clone(), spender.clone())],
        &None,
    );

    assert!(result.is_err());
    assert_eq!(
        TokenClient::new(&e, &token).allowance(&owner, &spender),
        500
    );
}

#[test]
fn rejects_empty_and_oversized_batches() {
    let (e, client) = setup();
    let owner = Address::generate(&e);
    assert_eq!(
        client.try_recall(&owner, &vec![&e], &None),
        Err(Ok(Error::EmptyBatch))
    );

    let mut items = vec![&e];
    for id in 0..=MAX_ITEMS {
        items.push_back(Item::Rule(id));
    }
    assert_eq!(
        client.try_recall(&owner, &items, &Some(0)),
        Err(Ok(Error::BatchTooLarge))
    );
}
