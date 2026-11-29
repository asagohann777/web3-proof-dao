import { sql } from 'drizzle-orm';
import { type AnySQLiteColumn, sqliteTable, text, integer, uniqueIndex, index, primaryKey, check } from 'drizzle-orm/sqlite-core';

export const members = sqliteTable('members', {
  id: text('id').primaryKey(),
  userId: text('user_id').notNull(),
  email: text('email').notNull(),
  displayName: text('display_name').notNull(),
  bio: text('bio').notNull().default(''),
  ageBand: text('age_band').notNull(),
  minimumAgeConfirmed: integer('minimum_age_confirmed', {mode:'boolean'}).notNull().default(false),
  guardianConsentDeclared: integer('guardian_consent_declared', {mode:'boolean'}).notNull().default(false),
  guardianVerified: integer('guardian_verified', {mode:'boolean'}).notNull().default(false),
  isFounder: integer('is_founder', {mode:'boolean'}).notNull().default(false),
  status: text('status').notNull().default('pending'),
  joinedAt: text('joined_at').notNull(),
  verifiedAt: text('verified_at'),
  registrationNumber: integer('registration_number'),
  joiningAmount: integer('joining_amount').notNull().default(0),
  referralCode: text('referral_code'),
  referrerId: text('referrer_id').references((): AnySQLiteColumn => members.id),
}, t => [uniqueIndex('members_registration_uidx').on(t.registrationNumber), uniqueIndex('members_referral_uidx').on(t.referralCode), uniqueIndex('members_user_uidx').on(t.userId), uniqueIndex('members_email_uidx').on(t.email), index('members_status_idx').on(t.status), index('members_referrer_idx').on(t.referrerId), check('members_status_check', sql`${t.status} IN ('pending','active','suspended')`), check('members_age_check', sql`${t.ageBand} IN ('under17','17','adult')`)]);

export const settings = sqliteTable('settings', {
  id: integer('id').primaryKey(),
  launchAt: text('launch_at'),
  paused: integer('paused', {mode:'boolean'}).notNull().default(false),
}, t => [check('settings_singleton', sql`${t.id} = 1`)]);

export const proposals = sqliteTable('proposals', {
  id:text('id').primaryKey(),
  authorId:text('author_id').notNull().references(()=>members.id),
  title:text('title').notNull(), body:text('body').notNull(), category:text('category').notNull(),
  kind:text('kind').notNull(), status:text('status').notNull().default('draft'),
  createdAt:text('created_at').notNull(), openedAt:text('opened_at'), closesAt:text('closes_at'), openToken:text('open_token'),
  electorateCount:integer('electorate_count').notNull().default(0),
  decisionReason:text('decision_reason'), decidedAt:text('decided_at'),
}, t=>[index('proposals_created_idx').on(t.createdAt), check('proposals_kind_check',sql`${t.kind} IN ('normal','major')`), check('proposals_status_check',sql`${t.status} IN ('draft','open','approved','rejected')`)]);

export const electorate = sqliteTable('electorate', {
  proposalId:text('proposal_id').notNull().references(()=>proposals.id),
  memberId:text('member_id').notNull().references(()=>members.id),
},t=>[primaryKey({columns:[t.proposalId,t.memberId]})]);

export const votes = sqliteTable('votes', {
  proposalId:text('proposal_id').notNull().references(()=>proposals.id),
  memberId:text('member_id').notNull().references(()=>members.id),
  choice:text('choice').notNull(), createdAt:text('created_at').notNull(),
},t=>[primaryKey({columns:[t.proposalId,t.memberId]}),check('votes_choice_check',sql`${t.choice} IN ('yes','no','abstain')`)]);

export const contributions = sqliteTable('contributions', {
  id:text('id').primaryKey(),memberId:text('member_id').notNull().references(()=>members.id),
  title:text('title').notNull(),body:text('body').notNull(),category:text('category').notNull(),
  status:text('status').notNull().default('submitted'),createdAt:text('created_at').notNull(),
},t=>[index('contributions_created_idx').on(t.createdAt),check('contributions_status_check',sql`${t.status} IN ('submitted','recognized')`)]);

export const ledger = sqliteTable('ledger', {
  id:text('id').primaryKey(),requestId:text('request_id').notNull(),
  memberId:text('member_id').notNull().references(()=>members.id),
  contributionId:text('contribution_id').notNull().references(()=>contributions.id),
  amount:integer('amount').notNull(),reason:text('reason').notNull(),
  actorId:text('actor_id').notNull().references(()=>members.id),createdAt:text('created_at').notNull(),monthKey:text('month_key').notNull(),
},t=>[uniqueIndex('ledger_contribution_uidx').on(t.contributionId),uniqueIndex('ledger_request_uidx').on(t.requestId),index('ledger_member_idx').on(t.memberId),index('ledger_month_idx').on(t.monthKey),check('ledger_amount_check',sql`${t.amount} > 0 AND ${t.amount} <= 100000`)]);

export const expenses = sqliteTable('expenses', {
  id:text('id').primaryKey(),category:text('category').notNull(),amount:integer('amount').notNull(),description:text('description').notNull(),
  spentAt:text('spent_at').notNull(),createdAt:text('created_at').notNull(),actorId:text('actor_id').notNull().references(()=>members.id),
},t=>[check('expenses_category_check',sql`${t.category} IN ('setup','review','operation','reserve')`),check('expenses_amount_check',sql`${t.amount} > 0`)]);

export const activity = sqliteTable('activity', {
  id:text('id').primaryKey(),action:text('action').notNull(),actorId:text('actor_id').notNull().references(()=>members.id),
  summary:text('summary').notNull(),createdAt:text('created_at').notNull(),
},t=>[index('activity_created_idx').on(t.createdAt)]);

/** One atomic credit row stores both direct rewards; the source member is unique. */
export const acquisitionAwards = sqliteTable('acquisition_awards', {
  id:text('id').primaryKey(),
  memberId:text('member_id').notNull().references(()=>members.id),
  referrerId:text('referrer_id').references(()=>members.id),
  joiningAmount:integer('joining_amount').notNull(),
  referralAmount:integer('referral_amount').notNull(),
  actorId:text('actor_id').notNull().references(()=>members.id),
  createdAt:text('created_at').notNull(),
  monthKey:text('month_key').notNull(),
}, t=>[
  uniqueIndex('acquisition_member_uidx').on(t.memberId),
  index('acquisition_referrer_idx').on(t.referrerId),
  index('acquisition_month_idx').on(t.monthKey),
  check('acquisition_joining_check',sql`${t.joiningAmount} IN (100,300,500)`),
  check('acquisition_referral_check',sql`(${t.referrerId} IS NULL AND ${t.referralAmount}=0) OR (${t.referrerId} IS NOT NULL AND ${t.referrerId}<>${t.memberId} AND ${t.referralAmount}=50)`),
]);
