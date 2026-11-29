import test from 'node:test';
import { REWARD_POLICY, joiningReward } from '../lib/rewards.ts';
import assert from 'node:assert/strict';
import { DAO_LIMITS, proposalOutcome, voteWindowOpen, eligibleAt, jstMonthBounds, firstYearBounds, validateGrant } from '../lib/rules.ts';

test('normal votes require a strict majority, while major votes require the full two thirds', () => {
  assert.equal(proposalOutcome({ kind: 'normal', electorateCount: 10, yes: 3, no: 3, abstain: 0 }).passed, false);
  assert.equal(proposalOutcome({ kind: 'normal', electorateCount: 10, yes: 4, no: 3, abstain: 0 }).passed, true);
  assert.equal(proposalOutcome({ kind: 'major', electorateCount: 10, yes: 4, no: 2, abstain: 0 }).passed, true);
  assert.equal(proposalOutcome({ kind: 'major', electorateCount: 100, yes: 66, no: 34, abstain: 0 }).passed, false);
  // The required two-thirds count stays exact even near the safe-integer bound.
  const huge = Number.MAX_SAFE_INTEGER;
  const needed = huge - Math.floor(huge / 3);
  assert.equal(proposalOutcome({ kind: 'major', electorateCount: huge, yes: needed, no: huge - needed, abstain: 0 }).passed, true);
  assert.equal(proposalOutcome({ kind: 'major', electorateCount: huge, yes: needed - 1, no: huge - needed + 1, abstain: 0 }).passed, false);
});

test('quorum is 20 percent rounded up with a five-person minimum', () => {
  const short = proposalOutcome({ kind: 'normal', electorateCount: 26, yes: 5, no: 0, abstain: 0 });
  assert.equal(short.quorumRequired, 6);
  assert.equal(short.quorumMet, false);
  assert.equal(short.passed, false);
  assert.equal(proposalOutcome({ kind: 'normal', electorateCount: 26, yes: 5, no: 0, abstain: 1 }).passed, true);
  assert.equal(proposalOutcome({ kind: 'normal', electorateCount: 5, yes: 4, no: 0, abstain: 0 }).passed, false);
});

test('abstentions satisfy quorum but do not dilute approval; all abstentions cannot pass', () => {
  const result = proposalOutcome({ kind: 'major', electorateCount: 10, yes: 2, no: 1, abstain: 2 });
  assert.equal(result.participation, 5);
  assert.equal(result.approvalRate, 2 / 3);
  assert.equal(result.passed, true);
  const abstentions = proposalOutcome({ kind: 'normal', electorateCount: 5, yes: 0, no: 0, abstain: 5 });
  assert.equal(abstentions.quorumMet, true);
  assert.equal(abstentions.approvalRate, 0);
  assert.equal(abstentions.passed, false);
});

test('fewer than five eligible members uses founder review, never a passed ballot', () => {
  for (const count of [0, 1, 4]) {
    const result = proposalOutcome({ kind: 'normal', electorateCount: count, yes: count, no: 0, abstain: 0 });
    assert.equal(result.founderReview, true);
    assert.equal(result.quorumMet, false);
    assert.equal(result.passed, false);
  }
  assert.equal(proposalOutcome({ kind: 'normal', electorateCount: 5, yes: 5, no: 0, abstain: 0 }).founderReview, false);
});

test('impossible or invalid vote totals fail rather than silently approving', () => {
  for (const yes of [-1, 1.5, Number.NaN, Infinity, Number.MAX_SAFE_INTEGER + 1]) {
    assert.throws(() => proposalOutcome({ kind: 'normal', electorateCount: 10, yes, no: 0, abstain: 0 }), RangeError);
  }
  assert.throws(() => proposalOutcome({ kind: 'major', electorateCount: 5, yes: 6, no: 0, abstain: 0 }), RangeError);
});

test('voting opens inclusively and closes exclusively, with invalid intervals closed', () => {
  const opened = '2026-11-29T04:00:00.000Z';
  const closed = '2026-12-06T04:00:00.000Z';
  assert.equal(voteWindowOpen(opened, closed, '2026-11-29T03:59:59.999Z'), false);
  assert.equal(voteWindowOpen(opened, closed, opened), true);
  assert.equal(voteWindowOpen(opened, closed, '2026-12-06T03:59:59.999Z'), true);
  assert.equal(voteWindowOpen(opened, closed, closed), false);
  assert.equal(voteWindowOpen(opened, opened, opened), false);
  assert.equal(voteWindowOpen(null, closed, opened), false);
  assert.equal(voteWindowOpen('not-a-date', closed, opened), false);
});

test('eligibility requires seven complete days and verification no later than the snapshot', () => {
  const joined = '2026-11-22T04:00:00.000Z';
  const snapshot = '2026-11-29T04:00:00.000Z';
  assert.equal(eligibleAt(joined, joined, 'active', '2026-11-29T03:59:59.999Z'), false);
  assert.equal(eligibleAt(joined, snapshot, 'active', snapshot), true);
  assert.equal(eligibleAt(joined, '2026-11-29T04:00:00.001Z', 'active', snapshot), false);
  assert.equal(eligibleAt(joined, null, 'active', snapshot), false);
  assert.equal(eligibleAt(joined, joined, 'pending', snapshot), false);
  assert.equal(eligibleAt(joined, joined, 'suspended', snapshot), false);
  assert.equal(eligibleAt(joined, '2026-11-21T04:00:00.000Z', 'active', snapshot), false);
});

test('Japan month resets at 15:00 UTC, including year rollover', () => {
  assert.deepEqual(jstMonthBounds('2026-11-30T14:59:59.999Z'), {
    start: '2026-10-31T15:00:00.000Z', end: '2026-11-30T15:00:00.000Z',
  });
  assert.deepEqual(jstMonthBounds('2026-11-30T15:00:00.000Z'), {
    start: '2026-11-30T15:00:00.000Z', end: '2026-12-31T15:00:00.000Z',
  });
  assert.deepEqual(jstMonthBounds('2026-12-31T15:00:00.000Z'), {
    start: '2026-12-31T15:00:00.000Z', end: '2027-01-31T15:00:00.000Z',
  });
  assert.throws(() => jstMonthBounds('invalid'), RangeError);
});

test('first-year interval preserves the launch instant and clamps Japanese leap-day anniversaries', () => {
  assert.deepEqual(firstYearBounds('2026-11-29T04:12:15.123Z'), {
    start: '2026-11-29T04:12:15.123Z', end: '2027-11-29T04:12:15.123Z',
  });
  // This is February 29, 01:00 in Japan, despite being February 28 UTC.
  assert.deepEqual(firstYearBounds('2024-02-28T16:00:00.000Z'), {
    start: '2024-02-28T16:00:00.000Z', end: '2025-02-27T16:00:00.000Z',
  });
  assert.deepEqual(firstYearBounds('2023-03-01T00:00:00.000Z'), {
    start: '2023-03-01T00:00:00.000Z', end: '2024-03-01T00:00:00.000Z',
  });
  assert.throws(() => firstYearBounds('invalid'), RangeError);
});

const grant = {
  amount: 100_000, recipientIsOwner: false, recipientVerified: true,
  monthlyTotal: 0, firstYearTotal: 0, totalAwarded: 0, inFirstYear: true,
};

test('grant amounts must be safe positive integers within the per-contribution maximum', () => {
  assert.equal(validateGrant(grant).ok, true);
  assert.equal(validateGrant({ ...grant, amount: 1 }).ok, true);
  for (const amount of [0, -1, 0.5, 100_001, Number.NaN, Infinity, Number.MAX_SAFE_INTEGER + 1]) {
    assert.equal(validateGrant({ ...grant, amount }).ok, false);
  }
});

test('founder and unverified recipients cannot receive participant grants', () => {
  assert.equal(validateGrant({ ...grant, recipientIsOwner: true }).ok, false);
  assert.equal(validateGrant({ ...grant, recipientVerified: false }).ok, false);
});

test('grant caps are inclusive, with one extra PFT rejected', () => {
  const monthly = { ...grant, monthlyTotal: 900_000, firstYearTotal: 900_000, totalAwarded: 900_000 };
  assert.equal(validateGrant(monthly).ok, true);
  assert.equal(validateGrant({ ...monthly, monthlyTotal: 900_001, totalAwarded: 900_001 }).ok, false);
  const firstYear = { ...grant, firstYearTotal: 9_900_000, totalAwarded: 9_900_000, contributionTotal: 7_900_000, contributionFirstYear: 7_900_000 };
  assert.equal(validateGrant(firstYear).ok, true);
  assert.equal(validateGrant({ ...firstYear, firstYearTotal: 9_900_001, totalAwarded: 9_900_001 }).ok, false);
  const total = { ...grant, inFirstYear: false, totalAwarded: 199_900_000 };
  assert.equal(validateGrant(total).ok, true);
  assert.equal(validateGrant({ ...total, totalAwarded: 199_900_001 }).ok, false);
});

test('ending the first year removes only that cap; monthly and pool caps remain', () => {
  assert.equal(validateGrant({ ...grant, inFirstYear: false, firstYearTotal: DAO_LIMITS.grantFirstYear, totalAwarded: DAO_LIMITS.grantFirstYear }).ok, true);
  assert.equal(validateGrant({ ...grant, inFirstYear: false, monthlyTotal: DAO_LIMITS.grantPerMonth, totalAwarded: DAO_LIMITS.grantPerMonth }).ok, false);
  assert.equal(validateGrant({ ...grant, inFirstYear: false, totalAwarded: DAO_LIMITS.participantPool }).ok, false);
});

test('corrupt totals fail closed rather than creating extra allowance', () => {
  for (const bad of [-1, 0.5, Number.NaN, Infinity]) {
    assert.equal(validateGrant({ ...grant, monthlyTotal: bad }).ok, false);
    assert.equal(validateGrant({ ...grant, firstYearTotal: bad }).ok, false);
    assert.equal(validateGrant({ ...grant, totalAwarded: bad }).ok, false);
  }
  assert.equal(validateGrant({ ...grant, monthlyTotal: 1, totalAwarded: 0 }).ok, false);
  assert.equal(validateGrant({ ...grant, firstYearTotal: 1, totalAwarded: 0 }).ok, false);
});


test('participation awards use exact verified-registration boundaries', () => {
  for (const [rank, amount] of [[1,500],[100,500],[101,300],[1000,300],[1001,100],[100000,100]]) {
    assert.equal(joiningReward(rank), amount);
  }
  for (const rank of [0,-1,1.5,NaN,Infinity,Number.MAX_SAFE_INTEGER+1]) assert.throws(() => joiningReward(rank), RangeError);
});

test('participant suballocations and first-year category caps fit their fixed ceilings', () => {
  assert.equal(REWARD_POLICY.acquisitionPool + REWARD_POLICY.contributionPool + REWARD_POLICY.adjustmentReserve, REWARD_POLICY.participantPool);
  assert.equal(REWARD_POLICY.participantPool, REWARD_POLICY.totalSupplyCap / 4);
  assert.equal(REWARD_POLICY.acquisitionFirstYear + REWARD_POLICY.contributionFirstYear, REWARD_POLICY.combinedFirstYear);
  assert.equal(REWARD_POLICY.acquisitionReviewAt, REWARD_POLICY.acquisitionPool * .7);
  assert.equal(REWARD_POLICY.referralAmount, 50);
});

test('contribution and combined first-year ceilings are independently enforced', () => {
  const base = { ...grant, amount:1, firstYearTotal:8_000_000, totalAwarded:8_000_000, contributionTotal:8_000_000, contributionFirstYear:8_000_000 };
  assert.equal(validateGrant(base).ok, false);
  assert.equal(validateGrant({...base, contributionFirstYear:7_999_999}).ok, true);
  assert.equal(validateGrant({...base, firstYearTotal:10_000_000, totalAwarded:10_000_000, contributionFirstYear:7_000_000}).ok, false);
  assert.equal(validateGrant({...base, inFirstYear:false}).ok, true);
});

test('contribution totals cannot exceed the combined ledger or draw on acquisition and reserve pools', () => {
  const base = { ...grant, amount:1, inFirstYear:false, totalAwarded:220_000_000, contributionTotal:199_999_999, contributionFirstYear:0 };
  assert.equal(validateGrant(base).ok, true);
  assert.equal(validateGrant({...base, contributionTotal:200_000_000}).ok, false);
  assert.equal(validateGrant({...base, contributionTotal:220_000_001}).ok, false);
  for (const bad of [-1,.5,NaN,Infinity]) assert.equal(validateGrant({...base, contributionTotal:bad}).ok, false);
});
