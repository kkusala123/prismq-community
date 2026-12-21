export const SCHEMA_STATEMENTS: string[] = [
  `CREATE TABLE IF NOT EXISTS system_settings (
    key TEXT PRIMARY KEY,
    value JSONB NOT NULL,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  );`,

  `CREATE TABLE IF NOT EXISTS users (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    username TEXT UNIQUE NOT NULL,
    email TEXT UNIQUE NOT NULL,
    password_hash TEXT NOT NULL,
    nickname TEXT NOT NULL,
    role TEXT NOT NULL DEFAULT 'member',
    settings JSONB NOT NULL DEFAULT '{"removeAfterCorrectCount":3,"autoNextOnCorrect":true}'::jsonb,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  );`,

  `ALTER TABLE users ADD COLUMN IF NOT EXISTS is_disabled BOOLEAN NOT NULL DEFAULT FALSE;`,
  `ALTER TABLE users ADD COLUMN IF NOT EXISTS wechat_openid TEXT;`,
  `CREATE UNIQUE INDEX IF NOT EXISTS idx_users_wechat_openid ON users (wechat_openid) WHERE wechat_openid IS NOT NULL;`,
  `ALTER TABLE users ADD COLUMN IF NOT EXISTS last_active_at TIMESTAMPTZ;`,
  `ALTER TABLE users ADD COLUMN IF NOT EXISTS total_active_seconds BIGINT NOT NULL DEFAULT 0;`,

  `CREATE TABLE IF NOT EXISTS user_usage_daily (
    user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    usage_date TEXT NOT NULL,
    active_seconds INTEGER NOT NULL DEFAULT 0,
    practice_seconds INTEGER NOT NULL DEFAULT 0,
    exam_seconds INTEGER NOT NULL DEFAULT 0,
    heartbeat_count INTEGER NOT NULL DEFAULT 0,
    last_path TEXT NOT NULL DEFAULT '',
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (user_id, usage_date)
  );`,

  `CREATE INDEX IF NOT EXISTS idx_user_usage_daily_date ON user_usage_daily(usage_date DESC);`,

  `CREATE TABLE IF NOT EXISTS admin_audit_logs (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    actor_id UUID REFERENCES users(id) ON DELETE SET NULL,
    actor_name TEXT NOT NULL DEFAULT '',
    action TEXT NOT NULL,
    target_type TEXT NOT NULL,
    target_id TEXT NOT NULL DEFAULT '',
    target_label TEXT NOT NULL DEFAULT '',
    detail JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  );`,

  `CREATE INDEX IF NOT EXISTS idx_admin_audit_logs_created ON admin_audit_logs(created_at DESC);`,

  `CREATE TABLE IF NOT EXISTS question_banks (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    owner_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    title TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    category TEXT NOT NULL DEFAULT '默认分类',
    visibility TEXT NOT NULL DEFAULT 'private',
    clone_count INTEGER NOT NULL DEFAULT 0,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  );`,

  `CREATE INDEX IF NOT EXISTS idx_question_banks_owner ON question_banks(owner_id);`,
  `CREATE INDEX IF NOT EXISTS idx_question_banks_visibility ON question_banks(visibility);`,

  `ALTER TABLE question_banks ADD COLUMN IF NOT EXISTS share_code TEXT;`,
  `ALTER TABLE question_banks ADD COLUMN IF NOT EXISTS share_password TEXT NOT NULL DEFAULT '';`,
  `ALTER TABLE question_banks ADD COLUMN IF NOT EXISTS share_enabled BOOLEAN NOT NULL DEFAULT FALSE;`,
  `ALTER TABLE question_banks ADD COLUMN IF NOT EXISTS share_expires_at TIMESTAMPTZ;`,
  `ALTER TABLE question_banks ADD COLUMN IF NOT EXISTS share_max_uses INTEGER;`,
  `ALTER TABLE question_banks ADD COLUMN IF NOT EXISTS content_version INTEGER NOT NULL DEFAULT 1;`,
  `ALTER TABLE question_banks ADD COLUMN IF NOT EXISTS last_change_summary TEXT NOT NULL DEFAULT '';`,
  `ALTER TABLE question_banks ADD COLUMN IF NOT EXISTS last_content_updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW();`,
  `ALTER TABLE question_banks ADD COLUMN IF NOT EXISTS source_bank_id UUID REFERENCES question_banks(id) ON DELETE SET NULL;`,
  `CREATE UNIQUE INDEX IF NOT EXISTS idx_question_banks_share_code_unique ON question_banks(share_code) WHERE share_code IS NOT NULL;`,
  `CREATE INDEX IF NOT EXISTS idx_question_banks_owner_source ON question_banks(owner_id, source_bank_id);`,

  `CREATE TABLE IF NOT EXISTS bank_shares (
    bank_id UUID NOT NULL REFERENCES question_banks(id) ON DELETE CASCADE,
    user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    granted_by UUID REFERENCES users(id) ON DELETE SET NULL,
    via TEXT NOT NULL DEFAULT 'direct',
    role TEXT NOT NULL DEFAULT 'viewer',
    allowed_chapter_ids JSONB NOT NULL DEFAULT '[]'::jsonb,
    link_id UUID,
    last_seen_version INTEGER NOT NULL DEFAULT 1,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (bank_id, user_id)
  );`,
  `ALTER TABLE bank_shares ADD COLUMN IF NOT EXISTS role TEXT NOT NULL DEFAULT 'viewer';`,
  `ALTER TABLE bank_shares ADD COLUMN IF NOT EXISTS allowed_chapter_ids JSONB NOT NULL DEFAULT '[]'::jsonb;`,
  `ALTER TABLE bank_shares ADD COLUMN IF NOT EXISTS link_id UUID;`,
  `ALTER TABLE bank_shares ADD COLUMN IF NOT EXISTS last_seen_version INTEGER NOT NULL DEFAULT 1;`,

  `CREATE INDEX IF NOT EXISTS idx_bank_shares_user ON bank_shares(user_id, created_at DESC);`,
  `CREATE INDEX IF NOT EXISTS idx_bank_shares_bank ON bank_shares(bank_id);`,

  `CREATE TABLE IF NOT EXISTS bank_share_links (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    bank_id UUID NOT NULL REFERENCES question_banks(id) ON DELETE CASCADE,
    code TEXT NOT NULL UNIQUE,
    label TEXT NOT NULL DEFAULT '',
    role TEXT NOT NULL DEFAULT 'viewer',
    password TEXT NOT NULL DEFAULT '',
    expires_at TIMESTAMPTZ,
    max_uses INTEGER,
    used_count INTEGER NOT NULL DEFAULT 0,
    chapter_ids JSONB NOT NULL DEFAULT '[]'::jsonb,
    is_active BOOLEAN NOT NULL DEFAULT TRUE,
    created_by UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  );`,
  `CREATE INDEX IF NOT EXISTS idx_bank_share_links_bank ON bank_share_links(bank_id, created_at DESC);`,

  `CREATE TABLE IF NOT EXISTS chapters (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    bank_id UUID NOT NULL REFERENCES question_banks(id) ON DELETE CASCADE,
    title TEXT NOT NULL,
    sort_order INTEGER NOT NULL DEFAULT 0,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  );`,

  `CREATE INDEX IF NOT EXISTS idx_chapters_bank_id ON chapters(bank_id);`,

  `CREATE TABLE IF NOT EXISTS questions (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    bank_id UUID NOT NULL REFERENCES question_banks(id) ON DELETE CASCADE,
    chapter_id UUID REFERENCES chapters(id) ON DELETE SET NULL,
    type TEXT NOT NULL,
    stem TEXT NOT NULL,
    options JSONB NOT NULL DEFAULT '[]'::jsonb,
    answer TEXT NOT NULL,
    explanation TEXT NOT NULL DEFAULT '',
    difficulty INTEGER NOT NULL DEFAULT 2,
    tags JSONB NOT NULL DEFAULT '[]'::jsonb,
    sort_order INTEGER NOT NULL DEFAULT 0,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  );`,

  `CREATE INDEX IF NOT EXISTS idx_questions_bank_id ON questions(bank_id);`,
  `CREATE INDEX IF NOT EXISTS idx_questions_chapter_id ON questions(chapter_id);`,
  `CREATE INDEX IF NOT EXISTS idx_questions_type ON questions(type);`,
  `ALTER TABLE questions ADD COLUMN IF NOT EXISTS star_rating INTEGER NOT NULL DEFAULT 0;`,
  `ALTER TABLE questions ADD COLUMN IF NOT EXISTS rating_reason TEXT NOT NULL DEFAULT '';`,
  `ALTER TABLE questions ADD COLUMN IF NOT EXISTS rated_at TIMESTAMPTZ;`,
  `CREATE INDEX IF NOT EXISTS idx_questions_bank_type ON questions(bank_id, type);`,
  `CREATE INDEX IF NOT EXISTS idx_questions_bank_diff_star ON questions(bank_id, difficulty, star_rating);`,

  `CREATE TABLE IF NOT EXISTS user_question_records (
    user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    question_id UUID NOT NULL REFERENCES questions(id) ON DELETE CASCADE,
    bank_id UUID NOT NULL REFERENCES question_banks(id) ON DELETE CASCADE,
    answered_count INTEGER NOT NULL DEFAULT 0,
    correct_count INTEGER NOT NULL DEFAULT 0,
    wrong_count INTEGER NOT NULL DEFAULT 0,
    consecutive_correct INTEGER NOT NULL DEFAULT 0,
    in_mistake_book BOOLEAN NOT NULL DEFAULT FALSE,
    is_mastered BOOLEAN NOT NULL DEFAULT FALSE,
    is_favorited BOOLEAN NOT NULL DEFAULT FALSE,
    note TEXT NOT NULL DEFAULT '',
    last_answer TEXT,
    last_is_correct BOOLEAN,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (user_id, question_id)
  );`,

  `CREATE INDEX IF NOT EXISTS idx_uqr_user_mistake ON user_question_records(user_id, in_mistake_book);`,
  `CREATE INDEX IF NOT EXISTS idx_uqr_user_fav ON user_question_records(user_id, is_favorited);`,
  `CREATE INDEX IF NOT EXISTS idx_uqr_user_bank ON user_question_records(user_id, bank_id);`,

  `CREATE TABLE IF NOT EXISTS user_bank_progress (
    user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    bank_id UUID NOT NULL REFERENCES question_banks(id) ON DELETE CASCADE,
    last_question_index INTEGER NOT NULL DEFAULT 0,
    last_mode TEXT NOT NULL DEFAULT 'sequential',
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (user_id, bank_id)
  );`,

  `CREATE TABLE IF NOT EXISTS exams (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    creator_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    bank_id UUID REFERENCES question_banks(id) ON DELETE SET NULL,
    title TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    exam_type TEXT NOT NULL DEFAULT 'mock',
    share_code TEXT UNIQUE NOT NULL,
    access_password TEXT NOT NULL DEFAULT '',
    allow_guest BOOLEAN NOT NULL DEFAULT TRUE,
    duration_minutes INTEGER NOT NULL DEFAULT 60,
    total_score NUMERIC(6,1) NOT NULL DEFAULT 100,
    pass_score NUMERIC(6,1) NOT NULL DEFAULT 60,
    shuffle_questions BOOLEAN NOT NULL DEFAULT FALSE,
    shuffle_options BOOLEAN NOT NULL DEFAULT FALSE,
    max_tab_switches INTEGER NOT NULL DEFAULT 5,
    max_attempts INTEGER NOT NULL DEFAULT 3,
    status TEXT NOT NULL DEFAULT 'active',
    questions_snapshot JSONB NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  );`,

  `CREATE INDEX IF NOT EXISTS idx_exams_creator ON exams(creator_id);`,
  `CREATE INDEX IF NOT EXISTS idx_exams_share_code ON exams(share_code);`,
  `ALTER TABLE exams ADD COLUMN IF NOT EXISTS assembly_meta JSONB NOT NULL DEFAULT '{}'::jsonb;`,

  `CREATE TABLE IF NOT EXISTS exam_submissions (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    exam_id UUID NOT NULL REFERENCES exams(id) ON DELETE CASCADE,
    user_id UUID REFERENCES users(id) ON DELETE SET NULL,
    participant_name TEXT NOT NULL,
    participant_identifier TEXT NOT NULL DEFAULT '',
    answers JSONB NOT NULL DEFAULT '{}'::jsonb,
    grading_detail JSONB NOT NULL DEFAULT '{}'::jsonb,
    score NUMERIC(6,1) NOT NULL DEFAULT 0,
    is_passed BOOLEAN NOT NULL DEFAULT FALSE,
    correct_count INTEGER NOT NULL DEFAULT 0,
    total_questions INTEGER NOT NULL DEFAULT 0,
    duration_seconds INTEGER NOT NULL DEFAULT 0,
    tab_switch_count INTEGER NOT NULL DEFAULT 0,
    started_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    submitted_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  );`,

  `CREATE INDEX IF NOT EXISTS idx_exam_submissions_exam ON exam_submissions(exam_id);`,
  `CREATE INDEX IF NOT EXISTS idx_exam_submissions_user ON exam_submissions(user_id);`,

  `CREATE TABLE IF NOT EXISTS ai_conversion_jobs (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    job_type TEXT NOT NULL DEFAULT 'extract',
    status TEXT NOT NULL DEFAULT 'queued',
    source_filename TEXT NOT NULL DEFAULT '',
    source_text TEXT NOT NULL DEFAULT '',
    source_char_count INTEGER NOT NULL DEFAULT 0,
    options JSONB NOT NULL DEFAULT '{}'::jsonb,
    target_bank_id UUID REFERENCES question_banks(id) ON DELETE SET NULL,
    new_bank_title TEXT NOT NULL DEFAULT '',
    auto_import BOOLEAN NOT NULL DEFAULT FALSE,
    progress_pct INTEGER NOT NULL DEFAULT 0,
    current_chunk INTEGER NOT NULL DEFAULT 0,
    total_chunks INTEGER NOT NULL DEFAULT 0,
    progress_message TEXT NOT NULL DEFAULT '已加入后台队列，等待处理...',
    model_used TEXT NOT NULL DEFAULT '',
    detected_answer_key BOOLEAN NOT NULL DEFAULT FALSE,
    result_drafts JSONB NOT NULL DEFAULT '[]'::jsonb,
    result_summary JSONB NOT NULL DEFAULT '{"total":0,"validCount":0,"errorCount":0,"warningCount":0,"duplicateCount":0}'::jsonb,
    result_canonical_text TEXT NOT NULL DEFAULT '',
    imported_bank_id UUID REFERENCES question_banks(id) ON DELETE SET NULL,
    imported_count INTEGER NOT NULL DEFAULT 0,
    skipped_count INTEGER NOT NULL DEFAULT 0,
    error_message TEXT NOT NULL DEFAULT '',
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    started_at TIMESTAMPTZ,
    finished_at TIMESTAMPTZ,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  );`,

  `CREATE INDEX IF NOT EXISTS idx_ai_jobs_user_created ON ai_conversion_jobs(user_id, created_at DESC);`,
  `CREATE INDEX IF NOT EXISTS idx_ai_jobs_status ON ai_conversion_jobs(status);`,

  // 清理历史版本因部分更新 JSON 传入 null 而导致的 "null" 字符串昵称
  `UPDATE users SET nickname = username WHERE BTRIM(COALESCE(nickname, '')) = '' OR LOWER(BTRIM(nickname)) IN ('null', 'undefined');`,

  // 考试完善配置、防小窗/虚拟机风控与实时监考会话
  `ALTER TABLE exams ADD COLUMN IF NOT EXISTS starts_at TIMESTAMPTZ;`,
  `ALTER TABLE exams ADD COLUMN IF NOT EXISTS ends_at TIMESTAMPTZ;`,
  `ALTER TABLE exams ADD COLUMN IF NOT EXISTS ended_at TIMESTAMPTZ;`,
  `ALTER TABLE exams ADD COLUMN IF NOT EXISTS block_emulator BOOLEAN NOT NULL DEFAULT FALSE;`,
  `ALTER TABLE exams ADD COLUMN IF NOT EXISTS strict_anti_cheat BOOLEAN NOT NULL DEFAULT TRUE;`,
  `ALTER TABLE exams ADD COLUMN IF NOT EXISTS auto_submit_on_cheat BOOLEAN NOT NULL DEFAULT TRUE;`,

  `ALTER TABLE exam_submissions ADD COLUMN IF NOT EXISTS accuracy NUMERIC(5,1) NOT NULL DEFAULT 0;`,
  `ALTER TABLE exam_submissions ADD COLUMN IF NOT EXISTS cheat_events JSONB NOT NULL DEFAULT '[]'::jsonb;`,
  `ALTER TABLE exam_submissions ADD COLUMN IF NOT EXISTS device_info JSONB NOT NULL DEFAULT '{}'::jsonb;`,
  `ALTER TABLE exam_submissions ADD COLUMN IF NOT EXISTS risk_flags JSONB NOT NULL DEFAULT '[]'::jsonb;`,
  `ALTER TABLE exam_submissions ADD COLUMN IF NOT EXISTS terminated_by_creator BOOLEAN NOT NULL DEFAULT FALSE;`,

  `CREATE TABLE IF NOT EXISTS exam_sessions (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    exam_id UUID NOT NULL REFERENCES exams(id) ON DELETE CASCADE,
    user_id UUID REFERENCES users(id) ON DELETE SET NULL,
    participant_name TEXT NOT NULL,
    participant_identifier TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL DEFAULT 'in_progress',
    draft_answers JSONB NOT NULL DEFAULT '{}'::jsonb,
    tab_switch_count INTEGER NOT NULL DEFAULT 0,
    cheat_events JSONB NOT NULL DEFAULT '[]'::jsonb,
    device_info JSONB NOT NULL DEFAULT '{}'::jsonb,
    risk_flags JSONB NOT NULL DEFAULT '[]'::jsonb,
    submission_id UUID REFERENCES exam_submissions(id) ON DELETE SET NULL,
    started_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    last_heartbeat_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  );`,
  `CREATE INDEX IF NOT EXISTS idx_exam_sessions_exam_status ON exam_sessions(exam_id, status);`,

  // 邮箱验证码记录表（注册验证 / 忘记密码重置）
  `CREATE TABLE IF NOT EXISTS email_verification_codes (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    email TEXT NOT NULL,
    purpose TEXT NOT NULL,
    code_hash TEXT NOT NULL,
    attempts INTEGER NOT NULL DEFAULT 0,
    expires_at TIMESTAMPTZ NOT NULL,
    used_at TIMESTAMPTZ,
    request_ip TEXT NOT NULL DEFAULT '',
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  );`,
  `CREATE INDEX IF NOT EXISTS idx_email_verification_codes_lookup ON email_verification_codes(email, purpose, created_at DESC);`,

  // 题库 AI 答案校题后台异步任务表
  `CREATE TABLE IF NOT EXISTS bank_audit_jobs (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    bank_id UUID NOT NULL REFERENCES question_banks(id) ON DELETE CASCADE,
    user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    status TEXT NOT NULL DEFAULT 'queued',
    total_questions INTEGER NOT NULL DEFAULT 0,
    processed_count INTEGER NOT NULL DEFAULT 0,
    correct_count INTEGER NOT NULL DEFAULT 0,
    suspect_count INTEGER NOT NULL DEFAULT 0,
    incorrect_count INTEGER NOT NULL DEFAULT 0,
    applied_count INTEGER NOT NULL DEFAULT 0,
    auto_apply_high_confidence BOOLEAN NOT NULL DEFAULT FALSE,
    progress_pct INTEGER NOT NULL DEFAULT 0,
    progress_message TEXT NOT NULL DEFAULT '已加入后台队列，等待校题...',
    model_used TEXT NOT NULL DEFAULT '',
    items JSONB NOT NULL DEFAULT '[]'::jsonb,
    error_message TEXT NOT NULL DEFAULT '',
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    started_at TIMESTAMPTZ,
    finished_at TIMESTAMPTZ,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  );`,
  `CREATE INDEX IF NOT EXISTS idx_bank_audit_jobs_bank_created ON bank_audit_jobs(bank_id, created_at DESC);`,
  `CREATE INDEX IF NOT EXISTS idx_bank_audit_jobs_status ON bank_audit_jobs(status);`,

  // 全服考试与一键开考预设标记
  `ALTER TABLE exams ADD COLUMN IF NOT EXISTS is_global BOOLEAN NOT NULL DEFAULT FALSE;`,
  `ALTER TABLE exams ADD COLUMN IF NOT EXISTS preset_key TEXT NOT NULL DEFAULT '';`,
  `CREATE INDEX IF NOT EXISTS idx_exams_global_status ON exams(is_global, status, created_at DESC);`,
  `UPDATE exams SET is_global = TRUE WHERE exam_type = 'global' AND is_global = FALSE;`,

  // 后台 AI 任务 Token、生成速度与调用遥测明细
  `ALTER TABLE ai_conversion_jobs ADD COLUMN IF NOT EXISTS telemetry JSONB NOT NULL DEFAULT '{}'::jsonb;`,
  `ALTER TABLE bank_audit_jobs ADD COLUMN IF NOT EXISTS telemetry JSONB NOT NULL DEFAULT '{}'::jsonb;`,

  // 全站 AI API 调用审计与 Token 统计表
  `CREATE TABLE IF NOT EXISTS ai_api_call_logs (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID REFERENCES users(id) ON DELETE SET NULL,
    feature TEXT NOT NULL DEFAULT 'other',
    target_type TEXT NOT NULL DEFAULT '',
    target_id TEXT NOT NULL DEFAULT '',
    target_label TEXT NOT NULL DEFAULT '',
    model TEXT NOT NULL DEFAULT '',
    config_source TEXT NOT NULL DEFAULT 'unknown',
    endpoint_host TEXT NOT NULL DEFAULT '',
    prompt_tokens INTEGER NOT NULL DEFAULT 0,
    completion_tokens INTEGER NOT NULL DEFAULT 0,
    total_tokens INTEGER NOT NULL DEFAULT 0,
    estimated BOOLEAN NOT NULL DEFAULT FALSE,
    latency_ms INTEGER NOT NULL DEFAULT 0,
    tokens_per_sec NUMERIC(10,1) NOT NULL DEFAULT 0,
    status TEXT NOT NULL DEFAULT 'ok',
    finish_reason TEXT NOT NULL DEFAULT '',
    error_message TEXT NOT NULL DEFAULT '',
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  );`,
  `CREATE INDEX IF NOT EXISTS idx_ai_call_logs_created ON ai_api_call_logs(created_at DESC);`,
  `CREATE INDEX IF NOT EXISTS idx_ai_call_logs_user_created ON ai_api_call_logs(user_id, created_at DESC);`,
  `CREATE INDEX IF NOT EXISTS idx_ai_call_logs_feature_created ON ai_api_call_logs(feature, created_at DESC);`,

  // 全站安全防护与上传查毒拦截事件表
  `CREATE TABLE IF NOT EXISTS security_events (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    event_type TEXT NOT NULL,
    severity TEXT NOT NULL DEFAULT 'warn',
    user_id UUID REFERENCES users(id) ON DELETE SET NULL,
    client_ip TEXT NOT NULL DEFAULT '',
    path TEXT NOT NULL DEFAULT '',
    method TEXT NOT NULL DEFAULT '',
    detail TEXT NOT NULL DEFAULT '',
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  );`,
  `CREATE INDEX IF NOT EXISTS idx_security_events_created ON security_events(created_at DESC);`,
  `CREATE INDEX IF NOT EXISTS idx_security_events_type_created ON security_events(event_type, created_at DESC);`,

  // 试卷生成日志表（记录组卷快照并支持与实时题库答案核对，自动清理保留 3 天）
  `CREATE TABLE IF NOT EXISTS exam_generation_logs (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    exam_id UUID REFERENCES exams(id) ON DELETE SET NULL,
    creator_id UUID REFERENCES users(id) ON DELETE SET NULL,
    exam_title TEXT NOT NULL DEFAULT '',
    exam_type TEXT NOT NULL DEFAULT 'mock',
    source_bank_ids JSONB NOT NULL DEFAULT '[]'::jsonb,
    shuffle_questions BOOLEAN NOT NULL DEFAULT FALSE,
    shuffle_options BOOLEAN NOT NULL DEFAULT FALSE,
    question_count INTEGER NOT NULL DEFAULT 0,
    assembly_meta JSONB NOT NULL DEFAULT '{}'::jsonb,
    questions_log JSONB NOT NULL DEFAULT '[]'::jsonb,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  );`,
  `CREATE INDEX IF NOT EXISTS idx_exam_gen_logs_created ON exam_generation_logs(created_at DESC);`,
  `CREATE INDEX IF NOT EXISTS idx_exam_gen_logs_exam ON exam_generation_logs(exam_id);`,

  // Pintia 风格在线编程 OJ 提交评测记录表
  `CREATE TABLE IF NOT EXISTS oj_submissions (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID REFERENCES users(id) ON DELETE CASCADE,
    question_id UUID NOT NULL REFERENCES questions(id) ON DELETE CASCADE,
    bank_id UUID REFERENCES question_banks(id) ON DELETE CASCADE,
    language TEXT NOT NULL DEFAULT 'python3',
    code TEXT NOT NULL,
    verdict TEXT NOT NULL,
    score NUMERIC(6,2) NOT NULL DEFAULT 0,
    max_score NUMERIC(6,2) NOT NULL DEFAULT 10,
    pass_count INTEGER NOT NULL DEFAULT 0,
    total_count INTEGER NOT NULL DEFAULT 0,
    time_ms INTEGER NOT NULL DEFAULT 0,
    memory_kb INTEGER NOT NULL DEFAULT 0,
    test_results JSONB NOT NULL DEFAULT '[]'::jsonb,
    feedback TEXT NOT NULL DEFAULT '',
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  );`,
  `CREATE INDEX IF NOT EXISTS idx_oj_submissions_user_q ON oj_submissions(user_id, question_id, created_at DESC);`,
  `CREATE INDEX IF NOT EXISTS idx_oj_submissions_created ON oj_submissions(created_at DESC);`,
  `ALTER TABLE oj_submissions ADD COLUMN IF NOT EXISTS result_code INTEGER NOT NULL DEFAULT 4;`,
  `ALTER TABLE oj_submissions ADD COLUMN IF NOT EXISTS pass_rate NUMERIC(5,4) NOT NULL DEFAULT 0;`,

  // HUSTOJ 题面配置与 .in/.out 测试数据、Prepend/Template/Append 附加代码表
  `CREATE TABLE IF NOT EXISTS oj_problem_configs (
    question_id UUID PRIMARY KEY REFERENCES questions(id) ON DELETE CASCADE,
    time_limit_ms INTEGER NOT NULL DEFAULT 2000,
    memory_limit_mb INTEGER NOT NULL DEFAULT 128,
    judge_mode TEXT NOT NULL DEFAULT 'oi',
    sample_input TEXT NOT NULL DEFAULT '',
    sample_output TEXT NOT NULL DEFAULT '',
    prepend_code JSONB NOT NULL DEFAULT '{}'::jsonb,
    template_code JSONB NOT NULL DEFAULT '{}'::jsonb,
    append_code JSONB NOT NULL DEFAULT '{}'::jsonb,
    test_cases JSONB NOT NULL DEFAULT '[]'::jsonb,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  );`,

  // 题目图片资源持久化存储表（按 sha256 去重，支持题目直显与 AI OCR 缓存）
  `CREATE TABLE IF NOT EXISTS question_media (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    sha256 TEXT NOT NULL UNIQUE,
    mime_type TEXT NOT NULL DEFAULT 'image/png',
    width INTEGER NOT NULL DEFAULT 0,
    height INTEGER NOT NULL DEFAULT 0,
    byte_size INTEGER NOT NULL DEFAULT 0,
    alt_text TEXT NOT NULL DEFAULT '',
    ocr_text TEXT,
    triage_decision TEXT,
    uploader_id UUID REFERENCES users(id) ON DELETE SET NULL,
    data_base64 TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  );`,
  `CREATE INDEX IF NOT EXISTS idx_question_media_sha256 ON question_media(sha256);`,

  // 题目语义向量索引表（支持 bge-m3 语义搜题、相似题推荐、薄弱知识点聚类与 AI 解析 RAG）
  `CREATE TABLE IF NOT EXISTS question_embeddings (
    question_id UUID PRIMARY KEY REFERENCES questions(id) ON DELETE CASCADE,
    bank_id UUID NOT NULL REFERENCES question_banks(id) ON DELETE CASCADE,
    model TEXT NOT NULL DEFAULT 'bge-m3',
    content_hash TEXT NOT NULL DEFAULT '',
    dim INTEGER NOT NULL DEFAULT 0,
    vector_b64 TEXT NOT NULL,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  );`,
  `CREATE INDEX IF NOT EXISTS idx_question_embeddings_bank ON question_embeddings(bank_id);`,
];
