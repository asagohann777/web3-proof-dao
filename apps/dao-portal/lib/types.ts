export type AgeBand = 'under17' | '17' | 'adult';
export type JoinAgeBand = '13to16' | '17' | 'adult';
export type Member = { id:string; displayName:string; bio:string; joinedAt:string; verifiedAt:string|null; status:'pending'|'active'|'suspended'; balance:number; registrationNumber:number|null; joiningAmount:number; onboardingStatus:'pending'|'credited'|'not_applicable'; referralCode?:string|null; referralCount?:number; referrerName?:string|null; ageBand?:AgeBand; minimumAgeConfirmed?:boolean; consentStatus?:string; guardianConsentDeclared?:boolean };
export type Proposal = { id:string; title:string; body:string; category:string; kind:'normal'|'major'; status:'draft'|'open'|'approved'|'rejected'; authorName:string; createdAt:string; openedAt:string|null; closesAt:string|null; electorateCount:number; yes:number; no:number; abstain:number; myVote:'yes'|'no'|'abstain'|null; eligible:boolean; decisionReason:string|null };
export type Contribution = { id:string; memberId:string; memberName:string; title:string; body:string; category:string; status:'submitted'|'recognized'; createdAt:string; awardAmount:number };
export type LedgerEntry = { id:string; memberId:string; memberName:string; amount:number; reason:string; createdAt:string; contributionId:string|null; kind:'joining'|'referral'|'contribution' };
export type Expense = { id:string; category:'setup'|'review'|'operation'|'reserve'; amount:number; description:string; spentAt:string; createdAt:string };
export type Activity = { id:string; action:string; actorName:string; summary:string; createdAt:string };
export type DaoState = { identity:{ authenticated:boolean; isOwner:boolean; method:'chatgpt'|'email'|'google'|'line'|null }; member:Member|null; members:Member[]; proposals:Proposal[]; contributions:Contribution[]; ledger:LedgerEntry[]; expenses:Expense[]; activity:Activity[]; settings:{launchAt:string|null; paused:boolean}; stats:{memberCount:number; verifiedCount:number; proposalCount:number; contributionCount:number; awardedTotal:number; awardedMonth:number; expenseTotal:number}; rewards:{acquisitionTotal:number;acquisitionCommitted:number;acquisitionPending:number;contributionTotal:number;acquisitionFirstYear:number;contributionFirstYear:number;firstYearTotal:number;pendingOnboardingCount:number;reviewDue:boolean;reviewReasons:string[];annualReviewAt:string|null}; ownerConfigured:boolean };
export type DaoAction =
 | {action:'join';displayName:string;bio:string;ageBand:JoinAgeBand;guardianConsentDeclared:boolean;referralCode?:string}
 | {action:'verifyMember';memberId:string;guardianReviewed:boolean;minimumAgeReviewed?:boolean}
 | {action:'settleOnboarding';memberId:string}
 | {action:'createProposal';title:string;body:string;category:string;kind:'normal'|'major'}
 | {action:'openProposal';proposalId:string}
 | {action:'vote';proposalId:string;choice:'yes'|'no'|'abstain'}
 | {action:'decideProposal';proposalId:string;approve:boolean;reason:string}
 | {action:'submitContribution';title:string;body:string;category:string}
 | {action:'award';contributionId:string;amount:number;reason:string;requestId:string}
 | {action:'recordExpense';category:Expense['category'];amount:number;description:string;spentAt:string}
 | {action:'startOperations'}
 | {action:'setPaused';paused:boolean;reason:string};
