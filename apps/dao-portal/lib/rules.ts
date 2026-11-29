import { REWARD_POLICY } from './rewards.ts';
/** Initial DAO policy, adopted 2026-11-30. These rules do not issue on-chain tokens. */
export const DAO_LIMITS = Object.freeze({
  registrationDays: 7,
  normalVotingDays: 7,
  majorVotingDays: 14,
  minimumVoters: 5,
  grantPerContribution: 100_000,
  grantPerMonth: 1_000_000,
  grantFirstYear: 10_000_000,
  participantPool: 250_000_000,
});

type DateInput = string | number | Date;
const DAY_MS = 86_400_000;
const JST_OFFSET_MS = 9 * 60 * 60 * 1000;

function millis(value: DateInput | null | undefined): number {
  if (value === null || value === undefined) return Number.NaN;
  return value instanceof Date ? value.getTime() : new Date(value).getTime();
}

function validCount(value: number): boolean {
  return Number.isSafeInteger(value) && value >= 0;
}

export type ProposalTally = {
  kind: 'normal' | 'major';
  electorateCount: number;
  yes: number;
  no: number;
  abstain: number;
};

/** A passed result is a tally result only; the founder must still approve execution. */
export function proposalOutcome(tally: ProposalTally) {
  const { kind, electorateCount, yes, no, abstain } = tally;
  if ((kind !== 'normal' && kind !== 'major') ||
      ![electorateCount, yes, no, abstain].every(validCount)) {
    throw new RangeError('投票集計には有効な議案種別と0以上の安全な整数を指定してください。');
  }
  const participation = yes + no + abstain;
  if (!Number.isSafeInteger(participation) || participation > electorateCount) {
    throw new RangeError('投票者数が確定した有権者数を超えています。');
  }
  const quorumRequired = Math.max(DAO_LIMITS.minimumVoters, Math.ceil(electorateCount / 5));
  const founderReview = electorateCount < DAO_LIMITS.minimumVoters;
  const quorumMet = !founderReview && participation >= quorumRequired;
  const decisive = yes + no;
  const approvalRate = decisive === 0 ? 0 : yes / decisive;
  // Avoid percentage rounding: a two-thirds vote must actually reach two thirds.
  const approved = kind === 'normal' ? yes > no : yes >= decisive - Math.floor(decisive / 3);
  const passed = !founderReview && quorumMet && decisive > 0 && approved;
  return { quorumRequired, participation, quorumMet, approvalRate, passed, founderReview };
}

/** Voting begins inclusively and closes exclusively at the stored UTC timestamps. */
export function voteWindowOpen(
  openedAt: DateInput | null,
  closesAt: DateInput | null,
  now: DateInput = new Date(),
): boolean {
  const [opened, closed, current] = [millis(openedAt), millis(closesAt), millis(now)];
  return [opened, closed, current].every(Number.isFinite) &&
    closed > opened && current >= opened && current < closed;
}

/** Evaluate eligibility against the opening snapshot, never the current member count. */
export function eligibleAt(
  joinedAt: DateInput | null,
  verifiedAt: DateInput | null,
  status: string,
  snapshotAt: DateInput = new Date(),
): boolean {
  const [joined, verified, snapshot] = [millis(joinedAt), millis(verifiedAt), millis(snapshotAt)];
  return status === 'active' && [joined, verified, snapshot].every(Number.isFinite) &&
    verified >= joined && verified <= snapshot &&
    snapshot - joined >= DAO_LIMITS.registrationDays * DAY_MS;
}

/** Half-open [start, end) calendar month in Japan, represented as UTC ISO timestamps. */
export function jstMonthBounds(now: DateInput = new Date()): { start: string; end: string } {
  const timestamp = millis(now);
  if (!Number.isFinite(timestamp)) throw new RangeError('有効な日時が必要です。');
  const local = new Date(timestamp + JST_OFFSET_MS);
  const year = local.getUTCFullYear();
  const month = local.getUTCMonth();
  const start = new Date(Date.UTC(year, month, 1) - JST_OFFSET_MS).toISOString();
  const end = new Date(Date.UTC(year, month + 1, 1) - JST_OFFSET_MS).toISOString();
  return { start, end };
}

/**
 * First 12 calendar months from the actual launch instant, in Japan time.
 * A February 29 launch reaches its anniversary on February 28 in a non-leap year.
 */
export function firstYearBounds(launchAt: DateInput): { start: string; end: string } {
  const timestamp = millis(launchAt);
  if (!Number.isFinite(timestamp)) throw new RangeError('有効な運営開始日時が必要です。');
  const local = new Date(timestamp + JST_OFFSET_MS);
  const nextYear = local.getUTCFullYear() + 1;
  const month = local.getUTCMonth();
  const lastDay = new Date(Date.UTC(nextYear, month + 1, 0)).getUTCDate();
  const day = Math.min(local.getUTCDate(), lastDay);
  const anniversary = Date.UTC(nextYear, month, day, local.getUTCHours(),
    local.getUTCMinutes(), local.getUTCSeconds(), local.getUTCMilliseconds()) - JST_OFFSET_MS;
  return { start: new Date(timestamp).toISOString(), end: new Date(anniversary).toISOString() };
}

export type GrantCheck = {
  amount: number;
  recipientIsOwner: boolean;
  recipientVerified: boolean;
  monthlyTotal: number;
  firstYearTotal: number;
  totalAwarded: number;
  inFirstYear: boolean;
  contributionTotal?: number;
  contributionFirstYear?: number;
};

/** Preliminary check only. Persistence must enforce these limits atomically as well. */
export function validateGrant(input: GrantCheck): { ok: boolean; error?: string } {
  const { amount, recipientIsOwner, recipientVerified, monthlyTotal, firstYearTotal, totalAwarded, inFirstYear } = input;
  if (typeof recipientIsOwner !== 'boolean' || typeof recipientVerified !== 'boolean' ||
      typeof inFirstYear !== 'boolean') {
    return { ok: false, error: '受領者と集計期間の確認情報が不正です。' };
  }
  if (!validCount(amount) || amount === 0 || amount > DAO_LIMITS.grantPerContribution) {
    return { ok: false, error: '付与数は1〜100,000 PFTの整数で指定してください。' };
  }
  if (recipientIsOwner) return { ok: false, error: '創設者本人と本人の屋号は参加者ボーナスの対象外です。' };
  if (!recipientVerified) return { ok: false, error: '会員確認が完了した参加者にのみ付与できます。' };
  if (![monthlyTotal, firstYearTotal, totalAwarded].every(validCount)) {
    return { ok: false, error: '付与済数量の集計値が不正です。' };
  }
  if (monthlyTotal > totalAwarded || firstYearTotal > totalAwarded) {
    return { ok: false, error: '付与済数量の集計値に不整合があります。' };
  }
  if (amount > DAO_LIMITS.grantPerMonth - monthlyTotal) {
    return { ok: false, error: '日本時間の当月付与上限100万PFTを超えます。' };
  }
  if (inFirstYear && amount > DAO_LIMITS.grantFirstYear - firstYearTotal) {
    return { ok: false, error: '運営開始から最初の12か月の付与上限1,000万PFTを超えます。' };
  }
  const contributionTotal = input.contributionTotal ?? totalAwarded;
  const contributionFirstYear = input.contributionFirstYear ?? firstYearTotal;
  if (![contributionTotal, contributionFirstYear].every(validCount) ||
      contributionTotal > totalAwarded || contributionFirstYear > contributionTotal || contributionFirstYear > firstYearTotal) {
    return { ok: false, error: '貢献枠の集計値が不正です。' };
  }
  if (inFirstYear && amount > REWARD_POLICY.contributionFirstYear - contributionFirstYear) {
    return { ok: false, error: '最初の12か月の貢献付与上限800万PFTを超えます。' };
  }
  if (amount > REWARD_POLICY.contributionPool - contributionTotal) {
    return { ok: false, error: '実貢献の生涯枠2億PFTを超えます。' };
  }
  return { ok: true };
}
