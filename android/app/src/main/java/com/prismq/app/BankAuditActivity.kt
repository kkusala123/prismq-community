package com.prismq.app

import android.app.Activity
import android.content.Context
import android.content.Intent
import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.filled.CheckCircle
import androidx.compose.material.icons.filled.Refresh
import androidx.compose.material.icons.filled.VerifiedUser
import androidx.compose.material3.Checkbox
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.FilterChip
import androidx.compose.material3.FilterChipDefaults
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Surface
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TopAppBar
import androidx.compose.material3.TopAppBarDefaults
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.SideEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.core.view.WindowCompat
import com.prismq.app.data.local.AppPreferences
import com.prismq.app.data.model.ApplyBankAuditJobFixesRequest
import com.prismq.app.data.model.BankAuditApplyFixDto
import com.prismq.app.data.model.BankAuditItemDto
import com.prismq.app.data.model.BankAuditJobDetailDto
import com.prismq.app.data.model.BankAuditJobSummaryDto
import com.prismq.app.data.model.CreateBankAuditJobRequest
import com.prismq.app.data.model.QuestionOption
import com.prismq.app.data.model.UpdateBankAuditItemRequest
import com.prismq.app.data.model.questionTypeLabel
import com.prismq.app.data.remote.ApiClient
import com.prismq.app.ui.components.FormattedContentText
import com.prismq.app.ui.components.KsbBadge
import com.prismq.app.ui.components.KsbBanner
import com.prismq.app.ui.components.KsbCard
import com.prismq.app.ui.components.KsbEmptyView
import com.prismq.app.ui.components.KsbLoadingView
import com.prismq.app.ui.components.KsbOutlineButton
import com.prismq.app.ui.components.KsbPrimaryButton
import com.prismq.app.ui.theme.KaoshibaoTheme
import com.prismq.app.ui.theme.KsbTheme
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

private data class AuditDraftEdit(
    val answer: String,
    val explanation: String
)

class BankAuditActivity : ComponentActivity() {

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        enableEdgeToEdge()

        val bankId = intent.getStringExtra(EXTRA_BANK_ID)?.trim().orEmpty()
        val bankTitle = intent.getStringExtra(EXTRA_BANK_TITLE)?.trim().orEmpty().ifBlank { "当前题库" }
        val totalQuestions = intent.getIntExtra(EXTRA_TOTAL_QUESTIONS, 0).coerceAtLeast(0)

        setContent {
            var darkTheme by remember { mutableStateOf(false) }
            LaunchedEffect(Unit) {
                val prefs = AppPreferences(applicationContext)
                val (token, userId) = prefs.readSession()
                if (token.isNotBlank()) {
                    ApiClient.updateToken(token)
                }
                if (userId.isNotBlank()) {
                    darkTheme = prefs.readUserPrefs(userId).darkMode
                }
            }

            val view = LocalView.current
            if (!view.isInEditMode) {
                SideEffect {
                    val window = (view.context as? Activity)?.window ?: return@SideEffect
                    val controller = WindowCompat.getInsetsController(window, view)
                    controller.isAppearanceLightStatusBars = !darkTheme
                    controller.isAppearanceLightNavigationBars = !darkTheme
                }
            }

            KaoshibaoTheme(darkTheme = darkTheme) {
                BankAuditScreen(
                    bankId = bankId,
                    bankTitle = bankTitle,
                    initialTotalQuestions = totalQuestions,
                    onClose = { finish() },
                    onMergedChanges = { setResult(Activity.RESULT_OK) }
                )
            }
        }
    }

    companion object {
        const val EXTRA_BANK_ID = "extra_bank_id"
        const val EXTRA_BANK_TITLE = "extra_bank_title"
        const val EXTRA_TOTAL_QUESTIONS = "extra_total_questions"

        fun createIntent(
            context: Context,
            bankId: String,
            bankTitle: String,
            totalQuestions: Int
        ): Intent {
            return Intent(context, BankAuditActivity::class.java).apply {
                putExtra(EXTRA_BANK_ID, bankId)
                putExtra(EXTRA_BANK_TITLE, bankTitle)
                putExtra(EXTRA_TOTAL_QUESTIONS, totalQuestions)
            }
        }
    }
}

private fun auditStatusLabel(status: String): String = when (status) {
    "queued" -> "排队中"
    "running" -> "后台校题中"
    "completed" -> "已完成"
    "failed" -> "执行失败"
    "cancelled" -> "已取消"
    else -> status
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun BankAuditScreen(
    bankId: String,
    bankTitle: String,
    initialTotalQuestions: Int,
    onClose: () -> Unit,
    onMergedChanges: () -> Unit
) {
    val palette = KsbTheme.colors
    val scope = rememberCoroutineScope()
    val api = remember { ApiClient.getApi() }

    var jobs by remember { mutableStateOf<List<BankAuditJobSummaryDto>>(emptyList()) }
    var activeJob by remember { mutableStateOf<BankAuditJobDetailDto?>(null) }
    var initialLoading by remember { mutableStateOf(true) }
    var submitting by remember { mutableStateOf(false) }
    var cancelling by remember { mutableStateOf(false) }
    var autoApplyHighConf by remember { mutableStateOf(false) }
    var filterMode by remember { mutableStateOf("issues") } // issues | unapplied | all
    var savingDraftId by remember { mutableStateOf<String?>(null) }
    var applyingId by remember { mutableStateOf<String?>(null) }
    var applyingBatch by remember { mutableStateOf(false) }

    var errorMsg by remember { mutableStateOf<String?>(null) }
    var statusMsg by remember { mutableStateOf<String?>(null) }

    val draftMap = remember { mutableStateMapOf<String, AuditDraftEdit>() }
    var selectedIds by remember { mutableStateOf<Set<String>>(emptySet()) }

    fun syncFromJob(job: BankAuditJobDetailDto, preserveLocalEdits: Boolean) {
        for (item in job.items) {
            if (!preserveLocalEdits || !draftMap.containsKey(item.questionId)) {
                draftMap[item.questionId] = AuditDraftEdit(
                    answer = item.suggestedAnswer.ifBlank { item.currentAnswer },
                    explanation = item.suggestedExplanation
                )
            }
        }
        val validIds = job.items.map { it.questionId }.toSet()
        val kept = selectedIds.filter { it in validIds }.toMutableSet()
        if (kept.isEmpty()) {
            job.items.forEach { item ->
                if (item.verdict == "incorrect" && !item.applied && item.suggestedAnswer.isNotBlank()) {
                    kept.add(item.questionId)
                }
            }
        }
        selectedIds = kept
    }

    suspend fun fetchJobDetail(jobId: String, preserveLocalEdits: Boolean) {
        val res = api.getBankAuditJob(bankId, jobId)
        activeJob = res.job
        val summary = BankAuditJobSummaryDto(
            id = res.job.id,
            bankId = res.job.bankId,
            userId = res.job.userId,
            status = res.job.status,
            totalQuestions = res.job.totalQuestions,
            processedCount = res.job.processedCount,
            correctCount = res.job.correctCount,
            suspectCount = res.job.suspectCount,
            incorrectCount = res.job.incorrectCount,
            appliedCount = res.job.appliedCount,
            autoApplyHighConfidence = res.job.autoApplyHighConfidence,
            progressPct = res.job.progressPct,
            progressMessage = res.job.progressMessage,
            modelUsed = res.job.modelUsed,
            errorMessage = res.job.errorMessage,
            createdAt = res.job.createdAt,
            startedAt = res.job.startedAt,
            finishedAt = res.job.finishedAt,
            updatedAt = res.job.updatedAt
        )
        jobs = listOf(summary) + jobs.filterNot { it.id == summary.id }
        syncFromJob(res.job, preserveLocalEdits)
    }

    suspend fun loadInitialJobs() {
        if (bankId.isBlank()) {
            errorMsg = "缺少题库标识，无法启动 AI 校题"
            initialLoading = false
            return
        }
        initialLoading = true
        errorMsg = null
        try {
            val listRes = api.listBankAuditJobs(bankId, limit = 10)
            jobs = listRes.jobs
            if (listRes.jobs.isNotEmpty()) {
                fetchJobDetail(listRes.jobs.first().id, preserveLocalEdits = false)
            } else {
                activeJob = null
            }
        } catch (e: Exception) {
            errorMsg = ApiClient.parseError(e)
        } finally {
            initialLoading = false
        }
    }

    LaunchedEffect(bankId) {
        loadInitialJobs()
    }

    // 活跃任务每 2 秒自动轮询一次进度
    val currentJobId = activeJob?.id
    val currentJobStatus = activeJob?.status
    LaunchedEffect(currentJobId, currentJobStatus) {
        if (currentJobId != null && (currentJobStatus == "queued" || currentJobStatus == "running")) {
            while (true) {
                delay(2000)
                try {
                    fetchJobDetail(currentJobId, preserveLocalEdits = true)
                    val latestStatus = activeJob?.status
                    if (latestStatus != "queued" && latestStatus != "running") {
                        break
                    }
                } catch (_: Exception) {
                    // 静默重试下一轮
                }
            }
        }
    }

    fun submitNewJob() {
        if (bankId.isBlank() || submitting) return
        submitting = true
        errorMsg = null
        statusMsg = null
        scope.launch {
            try {
                val res = api.createBankAuditJob(
                    bankId,
                    CreateBankAuditJobRequest(autoApplyHighConfidence = autoApplyHighConf)
                )
                activeJob = res.job
                syncFromJob(res.job, preserveLocalEdits = false)
                statusMsg = if (res.reused) {
                    "当前题库已有进行中的校题任务，已切换到实时进度"
                } else {
                    "已提交至服务端后台异步队列，退出本页也不会中断校题"
                }
                val listRes = api.listBankAuditJobs(bankId, limit = 10)
                jobs = listRes.jobs
            } catch (e: Exception) {
                errorMsg = ApiClient.parseError(e)
            } finally {
                submitting = false
            }
        }
    }

    fun cancelActiveJob() {
        val job = activeJob ?: return
        if (cancelling) return
        cancelling = true
        errorMsg = null
        scope.launch {
            try {
                val res = api.cancelBankAuditJob(bankId, job.id)
                activeJob = res.job
                statusMsg = "已取消该 AI 校题任务，已校完部分仍可修改与合并"
            } catch (e: Exception) {
                errorMsg = ApiClient.parseError(e)
            } finally {
                cancelling = false
            }
        }
    }

    fun saveDraftItem(item: BankAuditItemDto) {
        val job = activeJob ?: return
        val draft = draftMap[item.questionId] ?: AuditDraftEdit(
            answer = item.suggestedAnswer.ifBlank { item.currentAnswer },
            explanation = item.suggestedExplanation
        )
        savingDraftId = item.questionId
        errorMsg = null
        scope.launch {
            try {
                val res = api.updateBankAuditJobItem(
                    bankId = bankId,
                    jobId = job.id,
                    questionId = item.questionId,
                    body = UpdateBankAuditItemRequest(
                        suggestedAnswer = draft.answer,
                        suggestedExplanation = draft.explanation
                    )
                )
                activeJob = res.job
                statusMsg = "已暂存该题修正草稿"
            } catch (e: Exception) {
                errorMsg = ApiClient.parseError(e)
            } finally {
                savingDraftId = null
            }
        }
    }

    fun applyFixes(questionIds: List<String>, singleId: String? = null) {
        val job = activeJob ?: return
        if (questionIds.isEmpty()) return
        val itemsById = job.items.associateBy { it.questionId }
        val fixes = questionIds.mapNotNull { qid ->
            val item = itemsById[qid]
            val draft = draftMap[qid]
            val ans = (draft?.answer ?: item?.suggestedAnswer ?: "").trim()
            val exp = (draft?.explanation ?: item?.suggestedExplanation ?: "").trim()
            if (ans.isBlank()) null
            else BankAuditApplyFixDto(
                questionId = qid,
                answer = ans,
                explanation = exp.ifBlank { null }
            )
        }
        if (fixes.isEmpty()) {
            errorMsg = "请先为勾选题目填写有效的修正答案"
            return
        }

        if (singleId != null) applyingId = singleId else applyingBatch = true
        errorMsg = null
        statusMsg = null

        scope.launch {
            try {
                val res = api.applyBankAuditJobFixes(
                    bankId = bankId,
                    jobId = job.id,
                    body = ApplyBankAuditJobFixesRequest(fixes = fixes)
                )
                res.job?.let { updated ->
                    activeJob = updated
                    syncFromJob(updated, preserveLocalEdits = true)
                }
                val appliedSet = res.appliedIds.toSet()
                selectedIds = selectedIds.filterNot { it in appliedSet }.toSet()

                if (res.skippedCount > 0 && res.errors.isNotEmpty()) {
                    errorMsg = res.errors.first()
                }
                if (res.appliedCount > 0) {
                    onMergedChanges()
                    statusMsg = "已成功将 ${res.appliedCount} 道题目的修改合并进当前题库"
                }
            } catch (e: Exception) {
                errorMsg = ApiClient.parseError(e)
            } finally {
                applyingId = null
                applyingBatch = false
            }
        }
    }

    val currentJob = activeJob
    val items = currentJob?.items ?: emptyList()
    val isJobRunning = currentJob?.status == "queued" || currentJob?.status == "running"

    val issueItems = items.filter { it.verdict != "correct" || it.applied }
    val unappliedIssueItems = items.filter { it.verdict != "correct" && !it.applied }
    val filteredItems = when (filterMode) {
        "unapplied" -> unappliedIssueItems
        "all" -> items
        else -> issueItems
    }
    val selectedValidCount = selectedIds.count { qid ->
        items.any { it.questionId == qid && !it.applied }
    }

    Scaffold(
        containerColor = palette.canvas,
        modifier = Modifier.imePadding(),
        topBar = {
            TopAppBar(
                colors = TopAppBarDefaults.topAppBarColors(containerColor = palette.card),
                title = {
                    Column {
                        Text(
                            text = "AI 校题工作台",
                            fontSize = 16.sp,
                            fontWeight = FontWeight.Bold,
                            color = palette.textPrimary,
                            maxLines = 1
                        )
                        Text(
                            text = bankTitle,
                            fontSize = 11.sp,
                            color = palette.textMuted,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis
                        )
                    }
                },
                navigationIcon = {
                    IconButton(onClick = onClose) {
                        Icon(
                            Icons.AutoMirrored.Filled.ArrowBack,
                            contentDescription = "返回",
                            tint = palette.textPrimary
                        )
                    }
                },
                actions = {
                    IconButton(
                        enabled = !initialLoading,
                        onClick = {
                            scope.launch {
                                val targetId = activeJob?.id
                                if (targetId != null) {
                                    runCatching { fetchJobDetail(targetId, preserveLocalEdits = true) }
                                } else {
                                    loadInitialJobs()
                                }
                            }
                        }
                    ) {
                        Icon(
                            Icons.Default.Refresh,
                            contentDescription = "刷新进度",
                            tint = palette.brand
                        )
                    }
                }
            )
        },
        bottomBar = {
            if (selectedValidCount > 0) {
                Surface(
                    color = palette.card,
                    shadowElevation = 6.dp
                ) {
                    Column(modifier = Modifier.fillMaxWidth().navigationBarsPadding()) {
                        HorizontalDivider(color = palette.border)
                        Row(
                            modifier = Modifier
                                .fillMaxWidth()
                                .padding(horizontal = 14.dp, vertical = 10.dp),
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(10.dp)
                        ) {
                            Text(
                                text = "已选 $selectedValidCount 题",
                                fontSize = 13.sp,
                                fontWeight = FontWeight.Bold,
                                color = palette.textPrimary,
                                modifier = Modifier.weight(1f)
                            )
                            KsbPrimaryButton(
                                text = "合并所选修正进题库",
                                loading = applyingBatch,
                                containerColor = palette.ai,
                                onClick = { applyFixes(selectedIds.toList()) }
                            )
                        }
                    }
                }
            }
        }
    ) { innerPad ->
        if (initialLoading) {
            Box(modifier = Modifier.padding(innerPad).fillMaxSize()) {
                KsbLoadingView("正在加载 AI 校题任务与进度...")
            }
            return@Scaffold
        }

        LazyColumn(
            modifier = Modifier
                .fillMaxSize()
                .padding(innerPad),
            contentPadding = PaddingValues(14.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp)
        ) {
            if (errorMsg != null) {
                item { KsbBanner(text = errorMsg!!, isError = true) }
            }
            if (statusMsg != null) {
                item { KsbBanner(text = statusMsg!!, isError = false) }
            }

            // 顶部任务控制与进度卡片
            item {
                val totalQ = currentJob?.totalQuestions?.takeIf { it > 0 } ?: initialTotalQuestions
                val doneQ = currentJob?.processedCount ?: 0
                val pct = (currentJob?.progressPct ?: 0).coerceIn(0, 100)

                KsbCard(containerColor = palette.card) {
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.SpaceBetween
                    ) {
                        Row(
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(6.dp)
                        ) {
                            Icon(
                                Icons.Default.VerifiedUser,
                                contentDescription = null,
                                tint = palette.ai,
                                modifier = Modifier.size(18.dp)
                            )
                            Text(
                                text = "全库共 $totalQ 题",
                                fontSize = 14.sp,
                                fontWeight = FontWeight.Bold,
                                color = palette.textPrimary
                            )
                        }
                        if (currentJob != null) {
                            val badgeColors = when (currentJob.status) {
                                "completed" -> palette.successBg to palette.success
                                "failed" -> palette.errorBg to palette.error
                                "running", "queued" -> palette.aiBg to palette.ai
                                else -> palette.cardElevated to palette.textSecondary
                            }
                            KsbBadge(
                                text = auditStatusLabel(currentJob.status),
                                containerColor = badgeColors.first,
                                contentColor = badgeColors.second
                            )
                        }
                    }

                    if (!currentJob?.modelUsed.isNullOrBlank()) {
                        Spacer(modifier = Modifier.height(4.dp))
                        Text(
                            text = "校题模型：${currentJob?.modelUsed}",
                            fontSize = 11.sp,
                            color = palette.textMuted
                        )
                    }

                    Spacer(modifier = Modifier.height(8.dp))
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.SpaceBetween
                    ) {
                        Text(
                            text = "高置信度错答（≥90%）自动入库",
                            fontSize = 12.sp,
                            color = palette.textSecondary,
                            modifier = Modifier.weight(1f)
                        )
                        Switch(
                            checked = autoApplyHighConf,
                            enabled = !isJobRunning && !submitting,
                            onCheckedChange = { autoApplyHighConf = it }
                        )
                    }

                    if (currentJob != null) {
                        Spacer(modifier = Modifier.height(8.dp))
                        LinearProgressIndicator(
                            progress = { (pct / 100f).coerceIn(0f, 1f) },
                            modifier = Modifier
                                .fillMaxWidth()
                                .height(7.dp)
                                .clip(RoundedCornerShape(4.dp)),
                            color = when (currentJob.status) {
                                "failed" -> palette.error
                                "completed" -> palette.success
                                else -> palette.ai
                            },
                            trackColor = palette.cardElevated
                        )
                        Spacer(modifier = Modifier.height(6.dp))
                        Row(
                            modifier = Modifier.fillMaxWidth(),
                            horizontalArrangement = Arrangement.SpaceBetween
                        ) {
                            Text(
                                text = currentJob.progressMessage.ifBlank { "后台处理中..." },
                                fontSize = 11.sp,
                                color = palette.textSecondary,
                                modifier = Modifier.weight(1f)
                            )
                            Spacer(modifier = Modifier.width(8.dp))
                            Text(
                                text = "$doneQ/$totalQ ($pct%)",
                                fontSize = 11.sp,
                                fontWeight = FontWeight.Bold,
                                color = palette.ai
                            )
                        }
                        if (currentJob.errorMessage.isNotBlank()) {
                            Spacer(modifier = Modifier.height(6.dp))
                            Text(
                                text = currentJob.errorMessage,
                                fontSize = 11.sp,
                                color = palette.error
                            )
                        }
                    }

                    Spacer(modifier = Modifier.height(10.dp))
                    Row(
                        horizontalArrangement = Arrangement.spacedBy(8.dp),
                        modifier = Modifier.fillMaxWidth()
                    ) {
                        if (isJobRunning) {
                            KsbOutlineButton(
                                text = if (cancelling) "取消中..." else "取消校题任务",
                                enabled = !cancelling,
                                borderColor = palette.error,
                                contentColor = palette.error,
                                modifier = Modifier.weight(1f),
                                onClick = { cancelActiveJob() }
                            )
                        } else {
                            KsbPrimaryButton(
                                text = if (currentJob == null) "提交 AI 校题任务" else "提交新一轮 AI 校题",
                                loading = submitting,
                                enabled = totalQ > 0,
                                containerColor = palette.ai,
                                modifier = Modifier.weight(1f),
                                onClick = { submitNewJob() }
                            )
                        }
                    }

                    if (jobs.size > 1) {
                        Spacer(modifier = Modifier.height(8.dp))
                        Row(
                            modifier = Modifier.horizontalScroll(rememberScrollState()),
                            horizontalArrangement = Arrangement.spacedBy(6.dp)
                        ) {
                            jobs.take(5).forEachIndexed { idx, summary ->
                                val selected = summary.id == currentJob?.id
                                FilterChip(
                                    selected = selected,
                                    onClick = {
                                        scope.launch {
                                            runCatching { fetchJobDetail(summary.id, preserveLocalEdits = false) }
                                        }
                                    },
                                    label = {
                                        Text(
                                            text = "#${idx + 1} ${auditStatusLabel(summary.status)} (${summary.processedCount}/${summary.totalQuestions})",
                                            fontSize = 11.sp
                                        )
                                    }
                                )
                            }
                        }
                    }
                }
            }

            if (currentJob == null) {
                item {
                    KsbEmptyView(
                        icon = Icons.Default.VerifiedUser,
                        title = "暂无 AI 校题记录",
                        subtitle = "点击上方「提交 AI 校题任务」，服务端会在后台分批独立审题，退出页面不会中断，彻底避免超时 502。",
                        actionText = if (initialTotalQuestions > 0) "立即提交校题任务" else null,
                        onAction = if (initialTotalQuestions > 0) { { submitNewJob() } } else null
                    )
                }
            } else if (items.isEmpty()) {
                item {
                    KsbCard {
                        Text(
                            text = if (isJobRunning) {
                                "AI 正在后台完成首批试题校对，结果将在几秒内刷新展示..."
                            } else {
                                "本次任务暂无可展示的校题结果。"
                            },
                            fontSize = 13.sp,
                            color = palette.textSecondary
                        )
                    }
                }
            } else {
                // 汇总统计 + 筛选栏
                item {
                    KsbCard(contentPadding = PaddingValues(12.dp)) {
                        Row(
                            modifier = Modifier.horizontalScroll(rememberScrollState()),
                            horizontalArrangement = Arrangement.spacedBy(6.dp)
                        ) {
                            KsbBadge(
                                text = "一致 ${currentJob.correctCount}",
                                containerColor = palette.successBg,
                                contentColor = palette.success
                            )
                            KsbBadge(
                                text = "存疑 ${currentJob.suspectCount}",
                                containerColor = palette.warningBg,
                                contentColor = palette.warning
                            )
                            KsbBadge(
                                text = "疑似错答 ${currentJob.incorrectCount}",
                                containerColor = palette.errorBg,
                                contentColor = palette.error
                            )
                            if (currentJob.appliedCount > 0) {
                                KsbBadge(
                                    text = "已合并 ${currentJob.appliedCount}",
                                    containerColor = palette.brandSoft,
                                    contentColor = palette.brandDark
                                )
                            }
                        }
                        Spacer(modifier = Modifier.height(8.dp))
                        Row(
                            modifier = Modifier.horizontalScroll(rememberScrollState()),
                            horizontalArrangement = Arrangement.spacedBy(6.dp),
                            verticalAlignment = Alignment.CenterVertically
                        ) {
                            FilterChip(
                                selected = filterMode == "issues",
                                onClick = { filterMode = "issues" },
                                label = { Text("异常 (${issueItems.size})", fontSize = 12.sp) },
                                colors = FilterChipDefaults.filterChipColors(
                                    selectedContainerColor = palette.ai,
                                    selectedLabelColor = Color.White
                                )
                            )
                            FilterChip(
                                selected = filterMode == "unapplied",
                                onClick = { filterMode = "unapplied" },
                                label = { Text("未合并 (${unappliedIssueItems.size})", fontSize = 12.sp) },
                                colors = FilterChipDefaults.filterChipColors(
                                    selectedContainerColor = palette.ai,
                                    selectedLabelColor = Color.White
                                )
                            )
                            FilterChip(
                                selected = filterMode == "all",
                                onClick = { filterMode = "all" },
                                label = { Text("全部 (${items.size})", fontSize = 12.sp) },
                                colors = FilterChipDefaults.filterChipColors(
                                    selectedContainerColor = palette.ai,
                                    selectedLabelColor = Color.White
                                )
                            )
                            if (unappliedIssueItems.isNotEmpty()) {
                                TextButton(
                                    onClick = {
                                        val allIds = unappliedIssueItems.map { it.questionId }
                                        val allSelected = allIds.all { it in selectedIds }
                                        selectedIds = if (allSelected) emptySet() else allIds.toSet()
                                    }
                                ) {
                                    Text("全选/反选未合并", fontSize = 12.sp, color = palette.brand)
                                }
                            }
                        }
                    }
                }

                if (filteredItems.isEmpty()) {
                    item {
                        KsbEmptyView(
                            icon = Icons.Default.CheckCircle,
                            title = "当前筛选范围内暂无异常题",
                            subtitle = "可切换「全部」查看所有题目的核验结论"
                        )
                    }
                } else {
                    items(filteredItems, key = { it.questionId }) { item ->
                        AuditQuestionItemCard(
                            item = item,
                            draft = draftMap[item.questionId] ?: AuditDraftEdit(
                                answer = item.suggestedAnswer.ifBlank { item.currentAnswer },
                                explanation = item.suggestedExplanation
                            ),
                            selected = item.questionId in selectedIds,
                            savingDraft = savingDraftId == item.questionId,
                            applying = applyingId == item.questionId,
                            onToggleSelect = {
                                selectedIds = if (item.questionId in selectedIds) {
                                    selectedIds - item.questionId
                                } else {
                                    selectedIds + item.questionId
                                }
                            },
                            onDraftChange = { nextDraft ->
                                draftMap[item.questionId] = nextDraft
                            },
                            onSaveDraft = { saveDraftItem(item) },
                            onApplySingle = { applyFixes(listOf(item.questionId), singleId = item.questionId) }
                        )
                    }
                }
            }
        }
    }
}

@Composable
private fun AuditQuestionItemCard(
    item: BankAuditItemDto,
    draft: AuditDraftEdit,
    selected: Boolean,
    savingDraft: Boolean,
    applying: Boolean,
    onToggleSelect: () -> Unit,
    onDraftChange: (AuditDraftEdit) -> Unit,
    onSaveDraft: () -> Unit,
    onApplySingle: () -> Unit
) {
    val palette = KsbTheme.colors
    val verdictBadge = when {
        item.applied -> Triple("已合并入库", palette.successBg, palette.success)
        item.verdict == "incorrect" -> Triple("疑似错答", palette.errorBg, palette.error)
        item.verdict == "suspect" -> Triple("存疑待核", palette.warningBg, palette.warning)
        else -> Triple("答案一致", palette.cardElevated, palette.textSecondary)
    }

    val isChoice = item.type == "single" || item.type == "multiple" || item.type == "boolean"
    val quickOptions: List<QuestionOption> = if (item.type == "boolean") {
        listOf(
            QuestionOption(key = "A", content = "正确"),
            QuestionOption(key = "B", content = "错误")
        )
    } else {
        item.options
    }

    KsbCard(
        borderColor = when {
            item.applied -> palette.success.copy(alpha = 0.45f)
            item.verdict == "incorrect" -> palette.error.copy(alpha = 0.45f)
            item.verdict == "suspect" -> palette.warning.copy(alpha = 0.45f)
            else -> Color.Transparent
        },
        contentPadding = PaddingValues(14.dp)
    ) {
        Row(
            modifier = Modifier.fillMaxWidth(),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.SpaceBetween
        ) {
            Row(
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(6.dp),
                modifier = Modifier.weight(1f)
            ) {
                if (!item.applied) {
                    Checkbox(
                        checked = selected,
                        onCheckedChange = { onToggleSelect() },
                        modifier = Modifier.size(20.dp)
                    )
                }
                KsbBadge(
                    text = verdictBadge.first,
                    containerColor = verdictBadge.second,
                    contentColor = verdictBadge.third
                )
                KsbBadge(text = questionTypeLabel(item.type))
                KsbBadge(
                    text = "${item.confidence}%",
                    containerColor = palette.cardElevated,
                    contentColor = palette.textSecondary
                )
            }
        }

        Spacer(modifier = Modifier.height(8.dp))
        FormattedContentText(
            text = item.stem,
            fontSize = 13.sp,
            lineHeight = 20.sp,
            color = palette.textPrimary
        )

        if (item.options.isNotEmpty()) {
            Spacer(modifier = Modifier.height(8.dp))
            Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
                item.options.forEach { opt ->
                    Text(
                        text = "${opt.key}. ${opt.content}",
                        fontSize = 12.sp,
                        color = palette.textSecondary
                    )
                }
            }
        }

        Spacer(modifier = Modifier.height(8.dp))
        Row(horizontalArrangement = Arrangement.spacedBy(12.dp)) {
            Text(
                text = "原答案：${item.currentAnswer.ifBlank { "空" }}",
                fontSize = 12.sp,
                fontWeight = FontWeight.SemiBold,
                color = palette.textPrimary
            )
            if (item.suggestedAnswer.isNotBlank()) {
                Text(
                    text = "AI 建议：${item.suggestedAnswer}",
                    fontSize = 12.sp,
                    fontWeight = FontWeight.SemiBold,
                    color = palette.ai
                )
            }
        }

        if (item.reason.isNotBlank()) {
            Spacer(modifier = Modifier.height(4.dp))
            Text(
                text = "依据：${item.reason}",
                fontSize = 12.sp,
                color = palette.textSecondary
            )
        }

        if (!item.applied) {
            Spacer(modifier = Modifier.height(10.dp))
            Column(
                modifier = Modifier
                    .fillMaxWidth()
                    .background(palette.cardElevated.copy(alpha = 0.65f), RoundedCornerShape(12.dp))
                    .padding(10.dp),
                verticalArrangement = Arrangement.spacedBy(8.dp)
            ) {
                Text(
                    text = "修改目标答案（可直接点选或手动编辑后合并进题库）",
                    fontSize = 11.sp,
                    fontWeight = FontWeight.Bold,
                    color = palette.textSecondary
                )

                if (isChoice && quickOptions.isNotEmpty()) {
                    Row(
                        modifier = Modifier.horizontalScroll(rememberScrollState()),
                        horizontalArrangement = Arrangement.spacedBy(6.dp)
                    ) {
                        quickOptions.forEach { opt ->
                            val upperKey = opt.key.uppercase()
                            val upperDraft = draft.answer.uppercase()
                            val active = if (item.type == "multiple") {
                                upperDraft.contains(upperKey)
                            } else {
                                upperDraft.trim() == upperKey
                            }
                            Box(
                                modifier = Modifier
                                    .clip(RoundedCornerShape(8.dp))
                                    .background(if (active) palette.ai else palette.card)
                                    .clickable {
                                        val nextAns = if (item.type == "multiple") {
                                            val set = upperDraft
                                                .asSequence()
                                                .filter { it in 'A'..'Z' }
                                                .toMutableSet()
                                            if (upperKey.isNotEmpty()) {
                                                val ch = upperKey.first()
                                                if (!set.add(ch)) set.remove(ch)
                                            }
                                            set.sorted().joinToString(separator = "")
                                        } else {
                                            upperKey
                                        }
                                        onDraftChange(draft.copy(answer = nextAns))
                                    }
                                    .padding(horizontal = 10.dp, vertical = 5.dp)
                            ) {
                                Text(
                                    text = if (item.type == "boolean") "$upperKey (${opt.content})" else upperKey,
                                    fontSize = 12.sp,
                                    fontWeight = FontWeight.Bold,
                                    color = if (active) Color.White else palette.textPrimary
                                )
                            }
                        }
                    }
                }

                OutlinedTextField(
                    value = draft.answer,
                    onValueChange = { onDraftChange(draft.copy(answer = it)) },
                    label = { Text("修改后的目标答案", fontSize = 11.sp) },
                    singleLine = item.type != "short",
                    modifier = Modifier.fillMaxWidth()
                )

                OutlinedTextField(
                    value = draft.explanation,
                    onValueChange = { onDraftChange(draft.copy(explanation = it)) },
                    label = { Text("修改/补充解析（可选）", fontSize = 11.sp) },
                    minLines = 2,
                    maxLines = 4,
                    modifier = Modifier.fillMaxWidth()
                )

                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.spacedBy(8.dp)
                ) {
                    KsbOutlineButton(
                        text = if (savingDraft) "保存中..." else "暂存修改",
                        enabled = !savingDraft && !applying,
                        modifier = Modifier.weight(1f),
                        onClick = onSaveDraft
                    )
                    KsbPrimaryButton(
                        text = "合并入库",
                        loading = applying,
                        enabled = !savingDraft,
                        containerColor = palette.ai,
                        modifier = Modifier.weight(1f),
                        onClick = onApplySingle
                    )
                }
            }
        }
    }
}
