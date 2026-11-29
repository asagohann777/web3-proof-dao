/** Fixed allocation ceiling, not an on-chain issuance. Effective 2026-11-30. */
export const REWARD_POLICY = Object.freeze({
  totalSupplyCap: 1_000_000_000,
  participantPool: 250_000_000,
  acquisitionPool: 20_000_000,
  contributionPool: 200_000_000,
  adjustmentReserve: 30_000_000,
  acquisitionFirstYear: 2_000_000,
  contributionFirstYear: 8_000_000,
  combinedFirstYear: 10_000_000,
  combinedMonth: 1_000_000,
  referralAmount: 50,
  acquisitionReviewAt: 14_000_000,
});

export function joiningReward(registrationNumber: number): number {
  if (!Number.isSafeInteger(registrationNumber) || registrationNumber < 1) {
    throw new RangeError('参加順は1以上の安全な整数で指定してください。');
  }
  return registrationNumber <= 100 ? 500 : registrationNumber <= 1000 ? 300 : 100;
}
