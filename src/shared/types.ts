import type { QuestionSubtype } from './questionSubtypes.js';

export type QuestionType = 'single' | 'multiple' | 'boolean' | 'fill' | 'short';

export type UserRole = 'admin' | 'member';

export interface QuestionOption {
  key: string;
  content: string;
}

export interface AiRoleEndpointConfig {
  baseUrl?: string;
  apiKey?: string;
  model?: string;
}

export interface ImportExecutionPlan {
  documentProfile: string;
  recommendedChunkSize: number;
  chapterStructure: string[];
  skipPatterns: string[];
  questionBoundaryRule: string;
  answerMappingRule: string;
  typeInferenceRule: string;
  specialDirectives: string[];
  needPlannerReview: boolean;
  fallbackReason?: string;
}

export interface AiDualModelSummary {
  enabled: boolean;
  plannerModel: string;
  executorModel: string;
  plan?: ImportExecutionPlan;
  plannerCalls: number;
  executorCalls: number;
  plannerTokens: number;
  executorTokens: number;
  reviewedCount: number;
}

export interface AIConfig {
  baseUrl: string;
  apiKey: string;
  model: string;
  allowMemberUseSystemKey?: boolean;
  importPlanner?: AiRoleEndpointConfig;
  importExecutor?: AiRoleEndpointConfig;
  enableImportPlannerExecutor?: boolean;
}

export interface UserSettings {
  removeAfterCorrectCount: number;
  autoNextOnCorrect: boolean;
  autoNextDelayMs?: number;
  switchAnimationMs?: number;
  emailNotificationsEnabled?: boolean;
  aiConfig?: {
    baseUrl?: string;
    apiKey?: string;
    model?: string;
    importPlanner?: AiRoleEndpointConfig;
    importExecutor?: AiRoleEndpointConfig;
    enableImportPlannerExecutor?: boolean;
  };
}

export interface PublicUser {
  id: string;
  username: string;
  email: string;
  nickname: string;
  role: UserRole;
  isDisabled?: boolean;
  lastActiveAt?: string | null;
  totalActiveSeconds?: number;
  todayActiveSeconds?: number;
  todayPracticeSeconds?: number;
  settings: UserSettings;
  hasPersonalAiKey: boolean;
  systemAiAvailable: boolean;
  dualModelImportAvailable?: boolean;
  createdAt: string;
}

export type BankShareRole = 'viewer' | 'editor';

export interface QuestionBankSummary {
  id: string;
  ownerId: string;
  ownerName: string;
  title: string;
  description: string;
  category: string;
  visibility: 'private' | 'public';
  cloneCount: number;
  questionCount: number;
  chapterCount: number;
  practicedCount: number;
  mistakeCount: number;
  masteredCount: number;
  lastProgressIndex?: number;
  sharedWithMe?: boolean;
  shareRole?: 'owner' | 'admin' | 'editor' | 'viewer' | null;
  canEdit?: boolean;
  canExport?: boolean;
  canClone?: boolean;
  canManageShare?: boolean;
  allowedChapterIds?: string[];
  sharedUserCount?: number;
  shareEnabled?: boolean;
  contentVersion?: number;
  lastChangeSummary?: string;
  lastContentUpdatedAt?: string;
  hasUpdate?: boolean;
  updateCount?: number;
  createdAt: string;
  updatedAt: string;
}

export interface SharedBankUpdateItem {
  bankId: string;
  title: string;
  ownerName: string;
  category: string;
  contentVersion: number;
  lastSeenVersion: number;
  versionDelta: number;
  lastChangeSummary: string;
  lastContentUpdatedAt: string;
}

export interface BankShareMember {
  userId: string;
  username: string;
  email: string;
  nickname: string;
  via: 'direct' | 'code' | 'subscribe';
  role: BankShareRole;
  allowedChapterIds: string[];
  linkId?: string | null;
  linkLabel?: string;
  createdAt: string;
}

export interface BankShareLinkItem {
  id: string;
  bankId: string;
  code: string;
  label: string;
  role: BankShareRole;
  hasPassword: boolean;
  expiresAt: string | null;
  maxUses: number | null;
  usedCount: number;
  remainingUses: number | null;
  isExpired: boolean;
  isFull: boolean;
  chapterIds: string[];
  chapterNames: string[];
  isActive: boolean;
  createdAt: string;
}

export interface BankShareSettings {
  bankId: string;
  shareEnabled: boolean;
  shareCode: string;
  hasSharePassword: boolean;
  shareExpiresAt: string | null;
  shareMaxUses: number | null;
  mainLinkUsedCount: number;
  links: BankShareLinkItem[];
  members: BankShareMember[];
}

export interface SharedBankPreview {
  id: string;
  title: string;
  description: string;
  category: string;
  ownerName: string;
  visibility: 'private' | 'public';
  questionCount: number;
  requiresPassword: boolean;
  alreadyAccessible: boolean;
  requiresAuth: boolean;
  shareRole: BankShareRole;
  expiresAt: string | null;
  maxUses: number | null;
  usedCount: number;
  remainingUses: number | null;
  isExpired: boolean;
  isFull: boolean;
  isOneTime: boolean;
  linkLabel: string;
  chapterIds: string[];
  chapterNames: string[];
}

export interface ChapterItem {
  id: string;
  bankId: string;
  title: string;
  sortOrder: number;
  questionCount: number;
}

export interface QuestionRecordState {
  answeredCount: number;
  correctCount: number;
  wrongCount: number;
  consecutiveCorrect: number;
  inMistakeBook: boolean;
  isMastered: boolean;
  isFavorited: boolean;
  note: string;
  lastAnswer: string | null;
  lastIsCorrect: boolean | null;
}

export interface QuestionItem {
  id: string;
  bankId: string;
  chapterId: string | null;
  chapterTitle?: string;
  type: QuestionType;
  stem: string;
  options: QuestionOption[];
  answer: string;
  explanation: string;
  difficulty: number;
  starRating: number;
  ratingReason?: string;
  ratedAt?: string | null;
  tags: string[];
  sortOrder: number;
  createdAt: string;
  record?: QuestionRecordState;
}

export type DifficultyTier = 'easy' | 'medium' | 'hard';

export interface BankStatsSummary {
  typeCounts: Record<QuestionType, number>;
  difficultyCounts: {
    easy: number;
    medium: number;
    hard: number;
  };
  ratedCount: number;
  totalCount: number;
  avgDifficulty: number;
  avgStarRating: number;
}

export type ExamAssemblyStrategy =
  | 'balanced'
  | 'easy_first'
  | 'hard_focus'
  | 'high_star'
  | 'custom_ratio'
  | 'random';

export interface ExamAssemblyMeta {
  strategy: ExamAssemblyStrategy;
  difficultyRatio?: {
    easy: number;
    medium: number;
    hard: number;
  };
  minStarRating?: number;
  actualDistribution: {
    easy: number;
    medium: number;
    hard: number;
    avgDifficulty: number;
    avgStarRating: number;
    ratedCount: number;
  };
}

export interface ParsedQuestionDraft {
  tempId: string;
  type: QuestionType;
  stem: string;
  options: QuestionOption[];
  answer: string;
  explanation: string;
  chapterTitle: string;
  difficulty: number;
  tags: string[];
  errors: string[];
  warnings: string[];
  sourceLine?: number;
  isDuplicate?: boolean;
  aiInferredAnswer?: boolean;
}

export interface ImportValidationSummary {
  total: number;
  validCount: number;
  errorCount: number;
  warningCount: number;
  duplicateCount: number;
}

export type AiJobStatus = 'queued' | 'running' | 'completed' | 'failed' | 'cancelled';

export interface AiConversionJobOptions {
  defaultChapter?: string;
  preserveOriginalWording: boolean;
  autoGenerateExplanation: boolean;
  autoInferMissingAnswer: boolean;
  usePlannerExecutor?: boolean;
}

export interface AiConversionJobSummary {
  id: string;
  userId: string;
  jobType: 'extract';
  status: AiJobStatus;
  sourceFilename: string;
  sourceCharCount: number;
  options: AiConversionJobOptions;
  targetBankId: string | null;
  newBankTitle: string;
  autoImport: boolean;
  progressPct: number;
  currentChunk: number;
  totalChunks: number;
  progressMessage: string;
  modelUsed: string;
  detectedAnswerKey: boolean;
  resultSummary: ImportValidationSummary;
  importedBankId: string | null;
  importedCount: number;
  skippedCount: number;
  errorMessage: string;
  createdAt: string;
  startedAt: string | null;
  finishedAt: string | null;
  updatedAt: string;
}

export interface AiConversionJobDetail extends AiConversionJobSummary {
  sourceText: string;
  resultDrafts: ParsedQuestionDraft[];
  resultCanonicalText: string;
}

export type PracticeMode =
  | 'sequential'
  | 'random'
  | 'chapter'
  | 'type'
  | 'mistakes'
  | 'favorites'
  | 'unmastered'
  | 'unanswered';

export interface ExamQuestionSnapshot {
  questionId: string;
  type: QuestionType;
  stem: string;
  options: QuestionOption[];
  answer?: string;
  explanation?: string;
  difficulty?: number;
  starRating?: number;
  score: number;
  chapterTitle?: string;
  tags?: string[];
}

export interface CheatEventItem {
  type: string;
  detail: string;
  timestamp: string;
}

export interface ExamDeviceInfo {
  platform?: string;
  deviceLabel?: string;
  isEmulator?: boolean;
  isDebugged?: boolean;
  isVirtualSpace?: boolean;
  isMultiWindow?: boolean;
  reasons?: string[];
}

export interface ExamSummary {
  id: string;
  creatorId: string;
  creatorName?: string;
  bankId: string | null;
  bankTitle?: string;
  title: string;
  description: string;
  examType: 'mock' | 'published' | 'global';
  isGlobal?: boolean;
  presetKey?: string;
  shareCode: string;
  hasPassword: boolean;
  allowGuest: boolean;
  durationMinutes: number;
  startsAt?: string | null;
  endsAt?: string | null;
  endedAt?: string | null;
  totalScore: number;
  passScore: number;
  shuffleQuestions: boolean;
  shuffleOptions: boolean;
  maxTabSwitches: number;
  maxAttempts: number;
  blockEmulator?: boolean;
  strictAntiCheat?: boolean;
  autoSubmitOnCheat?: boolean;
  status: 'active' | 'closed';
  questionCount: number;
  assemblyMeta?: ExamAssemblyMeta;
  submissionCount?: number;
  inProgressCount?: number;
  avgScore?: number;
  avgAccuracy?: number;
  passRate?: number;
  createdAt: string;
}

export interface GradingDetailItem {
  isCorrect: boolean;
  earnedScore: number;
  maxScore: number;
  userAnswer: string;
  correctAnswer: string;
  explanation: string;
  comment?: string;
  subtype?: QuestionSubtype;
  blankResults?: Array<{
    index: number;
    userValue: string;
    standardValue: string;
    isCorrect: boolean;
  }>;
  ojResult?: {
    verdict: string;
    passCount: number;
    totalCount: number;
    timeMs: number;
  };
}

export interface ExamSubmissionItem {
  id: string;
  examId: string;
  examTitle?: string;
  shareCode?: string;
  userId: string | null;
  participantName: string;
  participantIdentifier: string;
  answers: Record<string, string>;
  gradingDetail: Record<string, GradingDetailItem>;
  score: number;
  totalScore?: number;
  passScore?: number;
  isPassed: boolean;
  correctCount: number;
  totalQuestions: number;
  accuracy?: number;
  durationSeconds: number;
  tabSwitchCount: number;
  cheatEvents?: CheatEventItem[];
  deviceInfo?: ExamDeviceInfo;
  riskFlags?: string[];
  terminatedByCreator?: boolean;
  startedAt: string;
  submittedAt: string;
}

export interface ActiveExamSessionItem {
  id: string;
  examId: string;
  userId: string | null;
  participantName: string;
  participantIdentifier: string;
  status: 'in_progress' | 'submitted' | 'terminated';
  answeredCount: number;
  tabSwitchCount: number;
  cheatEvents: CheatEventItem[];
  deviceInfo: ExamDeviceInfo;
  riskFlags: string[];
  startedAt: string;
  lastHeartbeatAt: string;
}

export const QUESTION_TYPE_LABELS: Record<QuestionType, string> = {
  single: '单选题',
  multiple: '多选题',
  boolean: '判断题',
  fill: '填空题',
  short: '简答题',
};

export const DIFFICULTY_LABELS: Record<number, string> = {
  1: '简单',
  2: '基础',
  3: '中等',
  4: '较难',
  5: '困难',
};

export const DIFFICULTY_TIER_LABELS: Record<DifficultyTier, string> = {
  easy: '简单 (1~2)',
  medium: '中等 (3)',
  hard: '较难 (4~5)',
};

export interface SystemPolicy {
  allowRegistration: boolean;
  allowWechatAutoRegister: boolean;
  requireEmailVerificationOnRegister?: boolean;
  enableExamResultEmailNotifications?: boolean;
}

export type MailProvider = 'disabled' | 'smtp' | 'resend';

export interface MailConfigView {
  provider: MailProvider;
  fromName: string;
  fromEmail: string;
  smtpHost: string;
  smtpPort: number;
  smtpSecure: boolean;
  smtpUser: string;
  smtpPassMasked: string;
  hasSmtpPass: boolean;
  resendApiKeyMasked: string;
  hasResendApiKey: boolean;
  enabled: boolean;
}

export interface AdminUsageDailyPoint {
  date: string;
  activeUsers: number;
  activeSeconds: number;
  practiceSeconds: number;
  examSeconds: number;
}

export interface AdminOverview {
  dbEngine: string;
  policy: SystemPolicy;
  users: {
    total: number;
    admins: number;
    disabled: number;
    todayActive: number;
    last7dActive: number;
  };
  content: {
    totalBanks: number;
    publicBanks: number;
    privateBanks: number;
    totalQuestions: number;
    ratedQuestions: number;
  };
  learning: {
    totalAnswered: number;
    totalCorrect: number;
    accuracyPercent: number;
  };
  exams: {
    totalExams: number;
    activeExams: number;
    totalSubmissions: number;
  };
  aiJobs: {
    total: number;
    running: number;
    failed: number;
  };
  usage: {
    todaySeconds: number;
    last7dSeconds: number;
    totalSeconds: number;
  };
  dailyTrend: AdminUsageDailyPoint[];
}

export interface AdminUserItem {
  id: string;
  username: string;
  email: string;
  nickname: string;
  role: UserRole;
  isDisabled: boolean;
  createdAt: string;
  lastActiveAt: string | null;
  totalActiveSeconds: number;
  todayActiveSeconds: number;
  last7dActiveSeconds: number;
  practiceSeconds: number;
  examSeconds: number;
  bankCount: number;
  questionCount: number;
  answeredCount: number;
  submissionCount: number;
}

export interface AdminUsageUserRank {
  userId: string;
  username: string;
  nickname: string;
  role: UserRole;
  isDisabled: boolean;
  activeSeconds: number;
  practiceSeconds: number;
  examSeconds: number;
  activeDays: number;
  lastActiveAt: string | null;
  lastPath: string;
}

export interface AdminUsageResponse {
  days: string;
  startDate: string | null;
  summary: {
    totalSeconds: number;
    practiceSeconds: number;
    examSeconds: number;
    activeUsers: number;
    avgSecondsPerActiveUser: number;
  };
  dailyTrend: AdminUsageDailyPoint[];
  userRanking: AdminUsageUserRank[];
  userDaily?: Array<{
    date: string;
    activeSeconds: number;
    practiceSeconds: number;
    examSeconds: number;
    heartbeatCount: number;
    lastPath: string;
  }>;
}

export interface AdminBankItem {
  id: string;
  ownerId: string;
  ownerUsername: string;
  ownerNickname: string;
  title: string;
  description: string;
  category: string;
  visibility: 'private' | 'public';
  cloneCount: number;
  questionCount: number;
  ratedCount: number;
  chapterCount: number;
  shareEnabled: boolean;
  sharedUserCount: number;
  createdAt: string;
  updatedAt: string;
}

export interface AdminExamItem {
  id: string;
  creatorId: string;
  creatorUsername: string;
  creatorNickname: string;
  bankId: string | null;
  bankTitle: string;
  title: string;
  examType: 'mock' | 'published';
  shareCode: string;
  status: 'active' | 'closed';
  questionCount: number;
  durationMinutes: number;
  submissionCount: number;
  avgScore: number | null;
  passRate: number | null;
  createdAt: string;
}

export type AdminAiJobCategory = 'extract' | 'audit';

export interface AiTelemetryCallEvent {
  seq: number;
  phase: string;
  label: string;
  model: string;
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
  latencyMs: number;
  tokensPerSec: number;
  estimated: boolean;
  finishReason?: string;
  status: 'ok' | 'error';
  errorMessage?: string;
  timestamp: string;
}

export interface AiJobTelemetry {
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
  estimated: boolean;
  callCount: number;
  errorCount: number;
  totalLatencyMs: number;
  lastLatencyMs: number;
  currentTokensPerSec: number;
  avgTokensPerSec: number;
  peakTokensPerSec: number;
  inFlight: boolean;
  inFlightStartedAt: string | null;
  inFlightElapsedMs: number;
  currentPhase: string;
  modelActual: string;
  configSource: 'personal' | 'system' | 'env' | 'unknown';
  endpointHost: string;
  lastCallAt: string | null;
  events: AiTelemetryCallEvent[];
  dualModel?: AiDualModelSummary;
}

export interface AdminAiJobItem {
  id: string;
  category: AdminAiJobCategory;
  userId: string;
  username: string;
  nickname: string;
  jobType: string;
  status: string;
  title: string;
  bankId: string | null;
  bankTitle: string;
  sourceFilename: string;
  sourceCharCount: number;
  progressPct: number;
  currentStep: number;
  totalSteps: number;
  progressMessage: string;
  modelUsed: string;
  extractedCount: number;
  importedCount: number;
  skippedCount: number;
  totalQuestions: number;
  processedCount: number;
  correctCount: number;
  suspectCount: number;
  incorrectCount: number;
  appliedCount: number;
  errorMessage: string;
  createdAt: string;
  startedAt: string | null;
  finishedAt: string | null;
  updatedAt: string | null;
  durationMs: number | null;
  telemetry: AiJobTelemetry;
}

export interface AdminAiJobsSummary {
  total: number;
  running: number;
  queued: number;
  completed: number;
  failed: number;
  cancelled: number;
  extractCount: number;
  auditCount: number;
  totalPromptTokens: number;
  totalCompletionTokens: number;
  totalTokens: number;
  activeTokensPerSec: number;
  avgTokensPerSec: number;
  totalImportedCount: number;
  totalAppliedCount: number;
}

export interface AdminAiJobExtractedDraftPreview {
  index: number;
  type: QuestionType;
  stem: string;
  answer: string;
  explanation: string;
  chapterTitle: string;
  optionCount: number;
  valid: boolean;
  duplicate: boolean;
  warnings: string[];
  errors: string[];
}

export interface AdminAiJobDetail extends AdminAiJobItem {
  autoImport: boolean;
  newBankTitle: string;
  importedBankId: string | null;
  importedBankTitle: string;
  detectedAnswerKey: boolean;
  options: Record<string, unknown>;
  resultSummary: ImportValidationSummary | null;
  typeBreakdown: Array<{ type: QuestionType; label: string; count: number }>;
  draftPreviews: AdminAiJobExtractedDraftPreview[];
  draftTotalCount: number;
  autoApplyHighConfidence: boolean;
  auditItems: BankAuditResultItem[];
}

export interface AdminAuditLogItem {
  id: string;
  actorId: string | null;
  actorName: string;
  action: string;
  targetType: string;
  targetId: string;
  targetLabel: string;
  detail: Record<string, unknown>;
  createdAt: string;
}

export interface AppUpdateReleaseInfo {
  versionName: string;
  versionCode: number;
  tagName: string;
  releaseNotes: string;
  publishedAt: string;
  fileName: string;
  fileSize: number;
  sha256: string;
  downloadUrl: string;
  forceUpdate: boolean;
  syncedAt: string;
}

export interface AppUpdateCheckResponse {
  hasUpdate: boolean;
  currentVersion: string;
  currentVersionCode: number;
  latest: AppUpdateReleaseInfo | null;
  lastCheckedAt: string | null;
}

export interface AppUpdateAdminConfig {
  githubRepo: string;
  hasGithubToken: boolean;
  enabled: boolean;
  pollIntervalMinutes: number;
  forceUpdateMinVersion: string;
}

export interface AppUpdateSyncResult {
  ok: boolean;
  updated: boolean;
  pushedClients: number;
  latest: AppUpdateReleaseInfo | null;
  error?: string;
}

export type BankAuditJobStatus = 'queued' | 'running' | 'completed' | 'failed' | 'cancelled';

export interface BankAuditResultItem {
  questionId: string;
  type: QuestionType;
  stem: string;
  options: QuestionOption[];
  verdict: 'correct' | 'suspect' | 'incorrect';
  originalAnswer?: string;
  originalExplanation?: string;
  currentAnswer: string;
  suggestedAnswer: string;
  confidence: number;
  reason: string;
  suggestedExplanation: string;
  applied: boolean;
}

export interface BankAuditJobSummary {
  id: string;
  bankId: string;
  userId: string;
  status: BankAuditJobStatus;
  totalQuestions: number;
  processedCount: number;
  correctCount: number;
  suspectCount: number;
  incorrectCount: number;
  appliedCount: number;
  autoApplyHighConfidence: boolean;
  progressPct: number;
  progressMessage: string;
  modelUsed: string;
  errorMessage: string;
  createdAt: string;
  startedAt: string | null;
  finishedAt: string | null;
  updatedAt: string;
}

export interface BankAuditJobDetail extends BankAuditJobSummary {
  items: BankAuditResultItem[];
}

export interface ExamLeaderboardEntry {
  rank: number;
  userId: string | null;
  participantName: string;
  score: number;
  totalScore: number;
  accuracy: number;
  correctCount: number;
  totalQuestions: number;
  durationSeconds: number;
  isPassed: boolean;
  submittedAt: string;
  isMe?: boolean;
}

export interface ExamLeaderboardResponse {
  examId: string;
  examTitle: string;
  isGlobal: boolean;
  totalScore: number;
  passScore: number;
  totalParticipants: number;
  myRank: number | null;
  entries: ExamLeaderboardEntry[];
}

export type ExamQuickPresetKey =
  | 'global_standard'
  | 'global_sprint'
  | 'global_hard'
  | 'mock_quick';

export interface ExamQuickPresetConfig {
  key: string;
  label: string;
  subtitle: string;
  examType: 'global' | 'mock';
  totalQuestions: number;
  durationMinutes: number;
  strategy: ExamAssemblyStrategy;
  passScorePercent: number;
  maxTabSwitches: number;
  strictAntiCheat: boolean;
  blockEmulator: boolean;
}

export interface ResourcePackNoticeBanner {
  id: string;
  title: string;
  message: string;
  tone: 'info' | 'brand' | 'warning';
  dismissible: boolean;
  enabled: boolean;
}

export interface ResourcePackConfigPayload {
  schemaVersion: number;
  noticeBanner?: ResourcePackNoticeBanner | null;
  examPresets?: ExamQuickPresetConfig[];
  strings?: Record<string, string>;
  themeOverrides?: {
    brandHex?: string;
    accentHex?: string;
  };
  featureFlags?: Record<string, boolean>;
}

export interface ResourcePackInfo {
  versionCode: number;
  versionName: string;
  releaseNotes: string;
  minAppVersionCode: number;
  silentUpdate: boolean;
  hasWebBundle?: boolean;
  webFileCount?: number;
  fileName: string;
  fileSize: number;
  sha256: string;
  downloadUrl: string;
  publishedAt: string;
  configPreview?: ResourcePackConfigPayload;
}

export interface ResourcePackCheckResponse {
  hasUpdate: boolean;
  currentPackVersion: number;
  appVersionCode: number;
  latest: ResourcePackInfo | null;
}

export type AiCallFeature =
  | 'explain'
  | 'similar'
  | 'repair'
  | 'extract'
  | 'extract_job'
  | 'audit'
  | 'audit_job'
  | 'rate'
  | 'generate'
  | 'test'
  | 'admin_ops'
  | 'other';

export const AI_CALL_FEATURE_LABELS: Record<AiCallFeature, string> = {
  explain: 'AI 一键解析',
  similar: 'AI 举一反三',
  repair: '一键修复/补解析',
  extract: 'AI 实时导题',
  extract_job: '后台导题任务',
  audit: '同步题库校题',
  audit_job: '后台校题任务',
  rate: 'AI 星级评级',
  generate: 'AI 智能出题',
  test: '接口连通探测',
  admin_ops: 'AI 运维助手',
  other: '其他 AI 调用',
};

export interface AiRepairChangeItem {
  index: number;
  tempId: string;
  stem: string;
  oldType: QuestionType;
  newType: QuestionType;
  oldAnswer: string;
  newAnswer: string;
  oldExplanation: string;
  newExplanation: string;
  answerFilled: boolean;
  explanationFilled: boolean;
}

export interface AdminAiCallLogItem {
  id: string;
  userId: string | null;
  username: string;
  nickname: string;
  feature: AiCallFeature;
  featureLabel: string;
  targetType: string;
  targetId: string;
  targetLabel: string;
  model: string;
  configSource: 'personal' | 'system' | 'env' | 'unknown';
  endpointHost: string;
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
  estimated: boolean;
  latencyMs: number;
  tokensPerSec: number;
  status: 'ok' | 'error';
  finishReason: string;
  errorMessage: string;
  createdAt: string;
}

export interface AdminAiCallFeatureStat {
  feature: AiCallFeature;
  label: string;
  callCount: number;
  totalTokens: number;
  promptTokens: number;
  completionTokens: number;
}

export interface AdminAiCallUserRank {
  userId: string;
  username: string;
  nickname: string;
  callCount: number;
  explainCount: number;
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
  lastCallAt: string;
}

export interface AdminAiCallLogsSummary {
  totalCalls: number;
  okCalls: number;
  errorCalls: number;
  todayCalls: number;
  todayTokens: number;
  totalPromptTokens: number;
  totalCompletionTokens: number;
  totalTokens: number;
  avgTokensPerSec: number;
  avgLatencyMs: number;
  byFeature: AdminAiCallFeatureStat[];
  byUser: AdminAiCallUserRank[];
}

export type SecurityEventType =
  | 'virus_detected'
  | 'macro_blocked'
  | 'zip_bomb_blocked'
  | 'malware_file_blocked'
  | 'scanner_probe'
  | 'crawler_blocked'
  | 'readonly_export_blocked'
  | 'readonly_clone_blocked'
  | 'rate_limited'
  | 'login_lockout';

export const SECURITY_EVENT_LABELS: Record<SecurityEventType, string> = {
  virus_detected: '病毒/木马拦截',
  macro_blocked: 'Office 宏文件拦截',
  zip_bomb_blocked: 'Zip 炸弹拦截',
  malware_file_blocked: '伪装可执行文件拦截',
  scanner_probe: '恶意扫描探测拦截',
  crawler_blocked: '自动化爬虫拦截',
  readonly_export_blocked: '只读分享越权导出拦截',
  readonly_clone_blocked: '只读分享越权克隆拦截',
  rate_limited: '高频请求限流',
  login_lockout: '连续登录失败锁定',
};

export interface AdminSecurityEventItem {
  id: string;
  eventType: SecurityEventType;
  eventLabel: string;
  severity: 'info' | 'warn' | 'high';
  userId: string | null;
  username: string;
  clientIp: string;
  path: string;
  method: string;
  detail: string;
  createdAt: string;
}

export interface AdminSecurityEventsResponse {
  clamav: {
    enabled: boolean;
    online: boolean;
    host: string;
    port: number;
  };
  oj?: {
    mode: 'remote' | 'local';
    enabled: boolean;
    online: boolean;
    url: string;
    languages: string[];
  };
  summary: {
    totalCount: number;
    todayCount: number;
    highSeverityCount: number;
    byType: Array<{ eventType: SecurityEventType; label: string; count: number }>;
  };
  events: AdminSecurityEventItem[];
}

export interface AdminAiOpsSnapshot {
  generatedAt: string;
  dbEngine: string;
  clamavOnline: boolean;
  clamavEnabled: boolean;
  ojOnline?: boolean;
  ojMode?: 'remote' | 'local';
  systemAiConfigured: boolean;
  systemAiModel: string;
  totalUsers: number;
  disabledUsers: number;
  recent7dNewUsers: number;
  activeUsers7d: number;
  totalBanks: number;
  totalQuestions: number;
  totalExams: number;
  aiCalls7d: number;
  aiFailedCalls7d: number;
  aiTokens7d: number;
  securityEvents7d: number;
  highSecurityEvents7d: number;
}

export interface AdminAiOpsResponse {
  mode: 'inspect' | 'chat';
  prompt: string;
  answer: string;
  model: string;
  generatedAt: string;
  usage: {
    promptTokens: number;
    completionTokens: number;
    totalTokens: number;
    latencyMs: number;
  };
  snapshot: AdminAiOpsSnapshot;
}

export interface ExamGenerationLogQuestionItem {
  index: number;
  questionId: string;
  bankId?: string;
  type: QuestionType;
  stem: string;
  options: QuestionOption[];
  answer: string;
  liveAnswer: string | null;
  answerMismatch: boolean;
  explanation?: string;
  score?: number;
}

export interface AdminExamGenerationLogItem {
  id: string;
  examId: string | null;
  creatorId: string | null;
  creatorName: string;
  examTitle: string;
  examType: string;
  sourceBankIds: string[];
  shuffleQuestions: boolean;
  shuffleOptions: boolean;
  questionCount: number;
  mismatchCount: number;
  deletedQuestionCount: number;
  assemblyMeta: Record<string, unknown>;
  questions: ExamGenerationLogQuestionItem[];
  createdAt: string;
}

export interface AdminExamGenerationLogsResponse {
  retentionDays: number;
  logs: AdminExamGenerationLogItem[];
}

export interface BankCompareAnswerDiffItem {
  questionId: string;
  type: QuestionType;
  stem: string;
  bankOptions: QuestionOption[];
  fileOptions: QuestionOption[];
  bankAnswer: string;
  fileAnswer: string;
  bankExplanation: string;
  fileExplanation: string;
}

export interface BankCompareFileOnlyItem {
  index: number;
  type: QuestionType;
  stem: string;
  options: QuestionOption[];
  answer: string;
  explanation: string;
  chapterTitle?: string;
  difficulty: number;
  tags: string[];
}

export interface BankCompareBankOnlyItem {
  questionId: string;
  type: QuestionType;
  stem: string;
  answer: string;
}

export type BankReimportChangeField =
  | 'stem'
  | 'options'
  | 'answer'
  | 'explanation'
  | 'type'
  | 'chapter';

export interface BankReimportSideItem {
  questionId?: string;
  index: number;
  type: QuestionType;
  stem: string;
  options: QuestionOption[];
  answer: string;
  explanation: string;
  chapterTitle: string;
  difficulty: number;
  tags: string[];
}

export interface BankReimportDiffPair {
  pairId: string;
  status: 'modified' | 'unchanged' | 'added' | 'removed';
  matchKind: 'exact' | 'skeleton' | 'similarity' | 'none';
  changedFields: BankReimportChangeField[];
  oldItem: BankReimportSideItem | null;
  newItem: BankReimportSideItem | null;
}

export interface BankCompareResult {
  filename: string;
  bankId: string;
  bankTitle: string;
  canEdit: boolean;
  fileQuestionCount: number;
  bankQuestionCount: number;
  sameCount: number;
  answerDiffs: BankCompareAnswerDiffItem[];
  onlyInFile: BankCompareFileOnlyItem[];
  onlyInBank: BankCompareBankOnlyItem[];
  pairs?: BankReimportDiffPair[];
  modifiedCount?: number;
  unchangedCount?: number;
  addedCount?: number;
  removedCount?: number;
}

export type OjLanguage = 'python3' | 'cpp' | 'c' | 'javascript' | 'typescript' | 'java';
export type OjVerdict = 'AC' | 'PE' | 'PC' | 'WA' | 'TLE' | 'MLE' | 'OLE' | 'RE' | 'CE';

export interface OjRuntimeInfo {
  available: boolean;
  binary: string;
  version: string;
}

export interface OjEngineStatus {
  mode: 'remote' | 'local';
  remoteConfigured: boolean;
  remoteOnline: boolean;
  remoteUrl: string;
  service: string;
  version: string;
  concurrencyLimit: number;
  activeJobs: number;
  queuedJobs: number;
  latencyMs: number;
  runtimes: Partial<Record<OjLanguage, OjRuntimeInfo>>;
}

export interface OjTestPair {
  name: string;
  input: string;
  output: string;
  score?: number;
}

export interface OjProblemConfig {
  questionId: string;
  timeLimitMs: number;
  memoryLimitMb: number;
  judgeMode: 'oi' | 'acm';
  sampleInput: string;
  sampleOutput: string;
  prependCode: Partial<Record<OjLanguage, string>>;
  templateCode: Partial<Record<OjLanguage, string>>;
  appendCode: Partial<Record<OjLanguage, string>>;
  testCases: OjTestPair[];
}

export interface OjTestCaseResult {
  index: number;
  name: string;
  status: OjVerdict;
  resultCode?: number;
  passed: boolean;
  score: number;
  maxScore: number;
  timeMs: number;
  memoryKb?: number;
  message: string;
}

export interface OjJudgeResponse {
  submissionId?: string;
  verdict: OjVerdict;
  resultCode?: number;
  passRate?: number;
  score: number;
  maxScore: number;
  passCount: number;
  totalCount: number;
  timeMs: number;
  memoryKb: number;
  testResults: OjTestCaseResult[];
  feedback: string;
  judgedBy?: 'kaoshibao-oj' | 'local';
  createdAt?: string;
}

export interface OjSubmissionItem {
  id: string;
  userId: string | null;
  username?: string;
  questionId: string;
  questionTitle?: string;
  bankId: string | null;
  bankTitle?: string;
  language: OjLanguage;
  code: string;
  verdict: OjVerdict;
  resultCode?: number;
  passRate?: number;
  score: number;
  maxScore: number;
  passCount: number;
  totalCount: number;
  timeMs: number;
  memoryKb: number;
  testResults: OjTestCaseResult[];
  feedback: string;
  createdAt: string;
}

export interface OjProblemSummary {
  questionId: string;
  bankId: string;
  bankTitle: string;
  chapterTitle: string;
  subtype: 'program' | 'code_fill';
  subtypeLabel: string;
  title: string;
  stem: string;
  difficulty: number;
  tags: string[];
  bestVerdict: OjVerdict | null;
  bestScore: number | null;
  submissionCount: number;
  lastSubmittedAt: string | null;
}

export interface EmbeddingConfigPublic {
  enabled: boolean;
  baseUrl: string;
  model: string;
  hasApiKey: boolean;
  apiKeyMasked: string;
}

export interface EmbeddingIndexStatus {
  totalQuestions: number;
  indexedQuestions: number;
  running: boolean;
  processedInCurrentRun: number;
  totalInCurrentRun: number;
  lastIndexedAt: string | null;
  lastError: string | null;
  model: string;
}

export interface SimilarQuestionItem {
  questionId: string;
  bankId: string;
  bankTitle: string;
  chapterTitle: string;
  type: QuestionType;
  stem: string;
  options: QuestionOption[];
  answer: string;
  explanation: string;
  similarityScore: number;
}

export interface WeaknessClusterItem {
  clusterId: string;
  label: string;
  questionCount: number;
  totalWrongCount: number;
  questionIds: string[];
  sampleStems: string[];
  bankTitles: string[];
}

export function isPresent(value: unknown): boolean {
  return value !== undefined && value !== null;
}

export function sanitizeDisplayName(raw: unknown, fallback = ''): string {
  if (raw === undefined || raw === null) return fallback;
  const trimmed = String(raw).trim();
  if (!trimmed) return fallback;
  const lower = trimmed.toLowerCase();
  if (lower === 'null' || lower === 'undefined') return fallback;
  return trimmed;
}
