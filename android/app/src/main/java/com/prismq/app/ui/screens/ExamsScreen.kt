package com.prismq.app.ui.screens

import android.graphics.Bitmap
import androidx.compose.foundation.Image
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Add
import androidx.compose.material.icons.filled.Assignment
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.ExposedDropdownMenuBox
import androidx.compose.material3.ExposedDropdownMenuDefaults
import androidx.compose.material3.FilterChip
import androidx.compose.material3.FloatingActionButton
import androidx.compose.material3.FloatingActionButtonDefaults
import androidx.compose.material3.Icon
import androidx.compose.material3.MenuAnchorType
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.platform.LocalClipboardManager
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.prismq.app.data.model.CreateExamRequest
import com.prismq.app.data.model.DifficultyRatioDto
import com.prismq.app.data.model.ExamAssemblyPreviewRequest
import com.prismq.app.data.model.ExamAssemblyPreviewResponse
import com.prismq.app.data.model.ExamLeaderboardResponse
import com.prismq.app.data.model.ExamQuickPresetDto
import com.prismq.app.data.model.ExamSubmissionItem
import com.prismq.app.data.model.ExamSummary
import com.prismq.app.data.model.QuestionBankSummary
import com.prismq.app.data.model.QuickCreateExamRequest
import com.prismq.app.data.model.ShareQrInfoResponse
import com.prismq.app.data.model.assemblyStrategyLabel
import com.prismq.app.data.remote.ApiClient
import com.prismq.app.ui.MainViewModel
import com.prismq.app.ui.components.BuiltInShareDialog
import com.prismq.app.ui.components.SelfTestBuilderDialog
import com.prismq.app.ui.components.KsbBadge
import com.prismq.app.ui.components.KsbBanner
import com.prismq.app.ui.components.KsbCard
import com.prismq.app.ui.components.KsbEmptyView
import com.prismq.app.ui.components.KsbLoadingView
import com.prismq.app.ui.components.KsbOutlineButton
import com.prismq.app.ui.components.KsbPrimaryButton
import com.prismq.app.ui.components.KsbPullRefreshBox
import com.prismq.app.ui.components.KsbSegmentedControl
import com.prismq.app.ui.theme.KsbTheme
import com.prismq.app.util.QrShareUtil
import com.prismq.app.util.ShareCodeParser
import kotlinx.coroutines.launch
import java.text.SimpleDateFormat
import java.util.Calendar
import java.util.Date
import java.util.Locale
import java.util.TimeZone

private val ASSEMBLY_STRATEGIES = listOf(
    "balanced" to "难度均衡(3:5:2)",
    "easy_first" to "基础递进(6:3:1)",
    "hard_focus" to "攻坚拔高(1.5:3.5:5)",
    "high_star" to "高星核心精选",
    "custom_ratio" to "自定义比例",
    "random" to "纯随机"
)

private val EXAM_MIN_STAR_OPTIONS = listOf(0 to "不限星级", 3 to "≥3★", 4 to "≥4★", 5 to "5★")
private val END_WINDOW_OPTIONS = listOf(
    0 to "不限截止",
    60 to "1小时后截止",
    180 to "3小时后截止",
    -1 to "今日23:59截止"
)

private fun computeEndsAtIso(windowMinutes: Int): String? {
    if (windowMinutes == 0) return null
    val cal = Calendar.getInstance()
    if (windowMinutes > 0) {
        cal.add(Calendar.MINUTE, windowMinutes)
    } else {
        cal.set(Calendar.HOUR_OF_DAY, 23)
        cal.set(Calendar.MINUTE, 59)
        cal.set(Calendar.SECOND, 59)
    }
    val fmt = SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ss'Z'", Locale.US)
    fmt.timeZone = TimeZone.getTimeZone("UTC")
    return fmt.format(Date(cal.timeInMillis))
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun ExamsScreen(
    viewModel: MainViewModel,
    onTakeExam: (shareCode: String) -> Unit,
    onOpenReport: (submissionId: String) -> Unit,
    onOpenAnalytics: (examId: String) -> Unit
) {
    val palette = KsbTheme.colors
    val context = LocalContext.current
    val clipboard = LocalClipboardManager.current
    val scope = rememberCoroutineScope()

    var activeTab by remember { mutableIntStateOf(0) }
    var exams by remember { mutableStateOf<List<ExamSummary>>(emptyList()) }
    var submissions by remember { mutableStateOf<List<ExamSubmissionItem>>(emptyList()) }
    var banks by remember { mutableStateOf<List<QuestionBankSummary>>(emptyList()) }

    var loading by remember { mutableStateOf(true) }
    var isRefreshing by remember { mutableStateOf(false) }
    var errorMsg by remember { mutableStateOf<String?>(null) }
    var statusMsg by remember { mutableStateOf<String?>(null) }
    var shareCodeInput by remember { mutableStateOf("") }

    var quickPresets by remember { mutableStateOf<List<ExamQuickPresetDto>>(viewModel.effectiveExamPresets()) }
    var quickBankId by remember { mutableStateOf("all") }
    var quickBankMenuOpen by remember { mutableStateOf(false) }
    var quickCreatingKey by remember { mutableStateOf<String?>(null) }
    var quickCreatedShareCode by remember { mutableStateOf<String?>(null) }
    var leaderboardModal by remember { mutableStateOf<ExamLeaderboardResponse?>(null) }
    var leaderboardLoading by remember { mutableStateOf(false) }

    var showCreateDialog by remember { mutableStateOf(false) }
    var showSelfTestDialog by remember { mutableStateOf(false) }
    var useCustomCounts by remember { mutableStateOf(false) }
    val customTypeCounts = remember {
        mutableStateMapOf("single" to "10", "multiple" to "4", "boolean" to "4", "fill" to "2", "short" to "0")
    }
    var selectedBankId by remember { mutableStateOf("all") }
    var bankMenuOpen by remember { mutableStateOf(false) }
    var examTitle by remember { mutableStateOf("") }
    var examType by remember { mutableStateOf("global") }
    var totalQuestionsText by remember { mutableStateOf("20") }
    var durationText by remember { mutableStateOf("45") }
    var endWindowOpt by remember { mutableIntStateOf(0) }
    var maxTabText by remember { mutableStateOf("5") }
    var blockEmulator by remember { mutableStateOf(true) }
    var strictAntiCheat by remember { mutableStateOf(true) }
    var strategy by remember { mutableStateOf("balanced") }
    var minStarRating by remember { mutableIntStateOf(0) }
    var easyRatioText by remember { mutableStateOf("30") }
    var mediumRatioText by remember { mutableStateOf("50") }
    var hardRatioText by remember { mutableStateOf("20") }

    var previewData by remember { mutableStateOf<ExamAssemblyPreviewResponse?>(null) }
    var previewLoading by remember { mutableStateOf(false) }
    var creating by remember { mutableStateOf(false) }

    var terminateTarget by remember { mutableStateOf<ExamSummary?>(null) }
    var terminating by remember { mutableStateOf(false) }

    var qrModalInfo by remember { mutableStateOf<ShareQrInfoResponse?>(null) }
    var qrBitmap by remember { mutableStateOf<Bitmap?>(null) }

    fun loadAll(fromPull: Boolean = false) {
        scope.launch {
            if (fromPull) isRefreshing = true
            else if (exams.isEmpty()) loading = true
            errorMsg = null
            try {
                val res = viewModel.api().listExams()
                exams = res.exams
                submissions = res.submissions
                val bankRes = viewModel.api().listBanks(scope = "all")
                banks = bankRes.banks
                val presetRes = runCatching { viewModel.api().getExamPresets() }.getOrNull()
                if (presetRes != null && presetRes.presets.isNotEmpty()) {
                    quickPresets = presetRes.presets
                } else {
                    quickPresets = viewModel.effectiveExamPresets()
                }
                if (selectedBankId.isEmpty()) {
                    selectedBankId = if (examType == "global") "all" else (banks.firstOrNull()?.id ?: "")
                }
            } catch (e: Exception) {
                errorMsg = ApiClient.parseError(e)
            } finally {
                loading = false
                isRefreshing = false
            }
        }
    }

    LaunchedEffect(Unit) { loadAll() }

    Scaffold(
        containerColor = palette.canvas,
        floatingActionButton = {
            FloatingActionButton(
                onClick = {
                    previewData = null
                    showCreateDialog = true
                },
                shape = CircleShape,
                elevation = FloatingActionButtonDefaults.elevation(0.dp, 0.dp),
                containerColor = palette.brand,
                contentColor = Color.White
            ) {
                Icon(Icons.Default.Add, contentDescription = "发起考试")
            }
        }
    ) { innerPad ->
        Column(
            modifier = Modifier
                .fillMaxSize()
                .padding(innerPad)
        ) {
            androidx.compose.foundation.layout.Box(
                modifier = Modifier.padding(horizontal = 20.dp, vertical = 8.dp)
            ) {
                KsbSegmentedControl(
                    items = listOf(
                        "0" to "在线考场 (${exams.size})",
                        "1" to "我的成绩 (${submissions.size})"
                    ),
                    selectedKey = activeTab.toString(),
                    onSelect = { activeTab = it.toIntOrNull() ?: 0 }
                )
            }

            if (loading && exams.isEmpty()) {
                KsbLoadingView("正在加载考试中心...")
                return@Column
            }

            KsbPullRefreshBox(
                isRefreshing = isRefreshing,
                onRefresh = { loadAll(fromPull = true) },
                modifier = Modifier.fillMaxSize()
            ) {
                LazyColumn(
                    modifier = Modifier.fillMaxSize(),
                    contentPadding = PaddingValues(horizontal = 20.dp, vertical = 10.dp),
                    verticalArrangement = Arrangement.spacedBy(12.dp)
                ) {
                if (errorMsg != null) item { KsbBanner(text = errorMsg!!, isError = true) }
                if (statusMsg != null) item { KsbBanner(text = statusMsg!!, isError = false) }

                item {
                    KsbCard(containerColor = palette.brandSoft.copy(alpha = 0.45f)) {
                        Row(
                            modifier = Modifier.fillMaxWidth(),
                            horizontalArrangement = Arrangement.SpaceBetween,
                            verticalAlignment = Alignment.CenterVertically
                        ) {
                            Column(modifier = Modifier.weight(1f)) {
                                Text("全服考试 · 一键开考", fontSize = 15.sp, fontWeight = FontWeight.Bold, color = palette.textPrimary)
                                Text("最多按一下，自动配好题量、时长与全服排行榜", fontSize = 11.sp, color = palette.textSecondary)
                            }
                            KsbBadge(text = "一键直发")
                        }
                        Spacer(modifier = Modifier.height(8.dp))
                        val quickBankLabel = if (quickBankId == "all") "自动选全服公共题池" else (banks.firstOrNull { it.id == quickBankId }?.title ?: "自动选全服公共题池")
                        ExposedDropdownMenuBox(
                            expanded = quickBankMenuOpen,
                            onExpandedChange = { quickBankMenuOpen = !quickBankMenuOpen }
                        ) {
                            OutlinedTextField(
                                value = quickBankLabel,
                                onValueChange = {},
                                readOnly = true,
                                label = { Text("抽题范围（默认全服题池）", fontSize = 11.sp) },
                                trailingIcon = { ExposedDropdownMenuDefaults.TrailingIcon(expanded = quickBankMenuOpen) },
                                singleLine = true,
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .menuAnchor(MenuAnchorType.PrimaryNotEditable)
                            )
                            ExposedDropdownMenu(
                                expanded = quickBankMenuOpen,
                                onDismissRequest = { quickBankMenuOpen = false }
                            ) {
                                DropdownMenuItem(
                                    text = { Text("自动选全服公共题池") },
                                    onClick = { quickBankId = "all"; quickBankMenuOpen = false }
                                )
                                banks.forEach { b ->
                                    DropdownMenuItem(
                                        text = { Text("${b.title} (${b.questionCount}题)") },
                                        onClick = { quickBankId = b.id; quickBankMenuOpen = false }
                                    )
                                }
                            }
                        }
                        Spacer(modifier = Modifier.height(8.dp))
                        Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                            quickPresets.chunked(2).forEach { rowPresets ->
                                Row(
                                    modifier = Modifier.fillMaxWidth(),
                                    horizontalArrangement = Arrangement.spacedBy(8.dp)
                                ) {
                                    rowPresets.forEach { preset ->
                                        val isBusy = quickCreatingKey == preset.key
                                        val btnText = if (isBusy) "组卷中..." else "${preset.label}\n${preset.subtitle}"
                                        KsbOutlineButton(
                                            text = if (isBusy) "生成中..." else preset.label,
                                            enabled = quickCreatingKey == null,
                                            borderColor = if (preset.examType == "global") palette.brand else palette.warning,
                                            contentColor = if (preset.examType == "global") palette.brand else palette.warning,
                                            modifier = Modifier.weight(1f),
                                            onClick = {
                                                quickCreatingKey = preset.key
                                                errorMsg = null
                                                statusMsg = null
                                                quickCreatedShareCode = null
                                                scope.launch {
                                                    try {
                                                        val res = viewModel.api().quickCreateExam(
                                                            QuickCreateExamRequest(
                                                                preset = preset.key,
                                                                bankId = quickBankId.takeIf { it.isNotBlank() && it != "all" }
                                                            )
                                                        )
                                                        if (res.examType == "mock") {
                                                            loadAll()
                                                            onTakeExam(res.shareCode)
                                                        } else {
                                                            quickCreatedShareCode = res.shareCode
                                                            statusMsg = "已一键发布全服考试「${res.title}」(${res.questionCount}题·${res.durationMinutes}分)，分享码：${res.shareCode}"
                                                            loadAll()
                                                        }
                                                    } catch (e: Exception) {
                                                        errorMsg = ApiClient.parseError(e)
                                                    } finally {
                                                        quickCreatingKey = null
                                                    }
                                                }
                                            }
                                        )
                                    }
                                    if (rowPresets.size == 1) {
                                        Spacer(modifier = Modifier.weight(1f))
                                    }
                                }
                            }
                        }
                        quickCreatedShareCode?.let { createdCode ->
                            Spacer(modifier = Modifier.height(8.dp))
                            KsbPrimaryButton(
                                text = "立即进入刚发布的全服考试 ($createdCode)",
                                modifier = Modifier.fillMaxWidth(),
                                onClick = { onTakeExam(createdCode) }
                            )
                        }
                    }
                }

                item {
                    KsbCard {
                        Row(
                            modifier = Modifier.fillMaxWidth(),
                            horizontalArrangement = Arrangement.SpaceBetween,
                            verticalAlignment = Alignment.CenterVertically
                        ) {
                            Column(modifier = Modifier.weight(1f)) {
                                Text("自由自测组卷", fontSize = 14.sp, fontWeight = FontWeight.Bold, color = palette.textPrimary)
                                Text("自由指定单选/多选/判断/填空等题数，交卷即出解析", fontSize = 11.sp, color = palette.textMuted)
                            }
                            KsbOutlineButton(
                                text = "自测组卷",
                                borderColor = palette.warning,
                                contentColor = palette.warning,
                                onClick = { showSelfTestDialog = true }
                            )
                        }
                    }
                }

                item {
                    KsbCard {
                        Text("凭考场分享码直接参试", fontSize = 14.sp, fontWeight = FontWeight.Bold, color = palette.textPrimary)
                        Spacer(modifier = Modifier.height(8.dp))
                        Row(
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(8.dp)
                        ) {
                            OutlinedTextField(
                                value = shareCodeInput,
                                onValueChange = { shareCodeInput = it },
                                placeholder = { Text("输入或粘贴分享码/链接/文案", fontSize = 13.sp) },
                                singleLine = true,
                                modifier = Modifier.weight(1f)
                            )
                            KsbPrimaryButton(
                                text = "进入考场",
                                enabled = ShareCodeParser.extractCode(shareCodeInput).isNotEmpty(),
                                onClick = {
                                    val code = ShareCodeParser.extractCode(shareCodeInput)
                                    if (code.isNotEmpty()) onTakeExam(code)
                                }
                            )
                        }
                    }
                }

                if (activeTab == 0) {
                    if (exams.isEmpty()) {
                        item {
                            KsbEmptyView(
                                icon = Icons.Default.Assignment,
                                title = "暂无活跃考场",
                                subtitle = "点击右下角 + 发起组织考试或模拟测验",
                                actionText = "发起考试 / 组卷",
                                onAction = { showCreateDialog = true }
                            )
                        }
                    } else {
                        items(exams, key = { it.id }) { exam ->
                            val isCreator =
                                exam.creatorId == viewModel.currentUser?.id ||
                                    viewModel.currentUser?.role == "admin"

                            KsbCard {
                                Row(
                                    modifier = Modifier.fillMaxWidth(),
                                    horizontalArrangement = Arrangement.SpaceBetween,
                                    verticalAlignment = Alignment.CenterVertically
                                ) {
                                    Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                                        val isGlobalExam = exam.isGlobal || exam.examType == "global"
                                        KsbBadge(
                                            text = when {
                                                isGlobalExam -> "全服考试"
                                                exam.examType == "published" -> "组织考试"
                                                else -> "模拟测验"
                                            }
                                        )
                                        KsbBadge(
                                            text = "码 ${exam.shareCode}",
                                            containerColor = palette.cardElevated,
                                            contentColor = palette.textSecondary
                                        )
                                        if (exam.blockEmulator) {
                                            KsbBadge(
                                                text = "禁虚拟机",
                                                containerColor = palette.errorBg,
                                                contentColor = palette.error
                                            )
                                        }
                                    }
                                    KsbBadge(
                                        text = if (exam.status == "active") "进行中" else "已终结",
                                        containerColor = if (exam.status == "active") palette.successBg else palette.errorBg,
                                        contentColor = if (exam.status == "active") palette.success else palette.error
                                    )
                                }
                                Spacer(modifier = Modifier.height(6.dp))
                                Text(exam.title, fontSize = 15.sp, fontWeight = FontWeight.Bold, color = palette.textPrimary)
                                Spacer(modifier = Modifier.height(4.dp))
                                Text(
                                    text = "${exam.questionCount} 题 · 总分 ${exam.totalScore.toInt()}（及格 ${exam.passScore.toInt()}）· 时长 ${exam.durationMinutes} 分钟",
                                    fontSize = 12.sp,
                                    color = palette.textSecondary
                                )
                                exam.assemblyMeta?.actualDistribution?.let { dist ->
                                    Spacer(modifier = Modifier.height(2.dp))
                                    Text(
                                        text = "策略：${assemblyStrategyLabel(exam.assemblyMeta.strategy)} · 易${dist.easy}/中${dist.medium}/难${dist.hard}",
                                        fontSize = 11.sp,
                                        color = palette.textMuted
                                    )
                                }
                                if ((exam.submissionCount ?: 0) > 0 || (exam.inProgressCount ?: 0) > 0) {
                                    Spacer(modifier = Modifier.height(4.dp))
                                    Text(
                                        text = "在考 ${exam.inProgressCount ?: 0} 人 · 已交卷 ${exam.submissionCount ?: 0} 人 · 均分 ${exam.avgScore ?: 0} · 正确率 ${exam.avgAccuracy ?: 0}% · 及格率 ${exam.passRate ?: 0}%",
                                        fontSize = 11.sp,
                                        fontWeight = FontWeight.SemiBold,
                                        color = palette.brand
                                    )
                                }
                                Spacer(modifier = Modifier.height(10.dp))
                                Row(
                                    modifier = Modifier.fillMaxWidth(),
                                    horizontalArrangement = Arrangement.spacedBy(6.dp)
                                ) {
                                    KsbPrimaryButton(
                                        text = "参试",
                                        enabled = exam.status == "active",
                                        modifier = Modifier.weight(1f),
                                        onClick = { onTakeExam(exam.shareCode) }
                                    )
                                    KsbOutlineButton(
                                        text = "二维码/微信",
                                        onClick = {
                                            scope.launch {
                                                try {
                                                    val qr = viewModel.api().getExamShareQr(exam.id)
                                                    qrBitmap = QrShareUtil.generateSharePosterBitmap(
                                                        qrContent = qr.shareUrl,
                                                        title = qr.title,
                                                        shareCode = qr.shareCode,
                                                        subtitle = "微信扫码或长按识别 · 直达小程序参试",
                                                        wxacodeDataUrl = qr.wxacodeDataUrl
                                                    )
                                                    qrModalInfo = qr
                                                } catch (e: Exception) {
                                                    errorMsg = ApiClient.parseError(e)
                                                }
                                            }
                                        }
                                    )
                                }
                                if (exam.isGlobal || exam.examType == "global" || isCreator) {
                                    Spacer(modifier = Modifier.height(6.dp))
                                    Row(
                                        modifier = Modifier.fillMaxWidth(),
                                        horizontalArrangement = Arrangement.spacedBy(6.dp)
                                    ) {
                                        if (exam.isGlobal || exam.examType == "global") {
                                            KsbOutlineButton(
                                                text = if (leaderboardLoading) "加载榜..." else "全服排行榜",
                                                borderColor = palette.warning,
                                                contentColor = palette.warning,
                                                modifier = Modifier.weight(1f),
                                                onClick = {
                                                    leaderboardLoading = true
                                                    scope.launch {
                                                        try {
                                                            leaderboardModal = viewModel.api().getExamLeaderboard(exam.id)
                                                        } catch (e: Exception) {
                                                            errorMsg = ApiClient.parseError(e)
                                                        } finally {
                                                            leaderboardLoading = false
                                                        }
                                                    }
                                                }
                                            )
                                        }
                                        if (isCreator) {
                                            KsbOutlineButton(
                                                text = "考情分析",
                                                borderColor = palette.ai,
                                                contentColor = palette.ai,
                                                modifier = Modifier.weight(1f),
                                                onClick = { onOpenAnalytics(exam.id) }
                                            )
                                        }
                                        if (isCreator && exam.status == "active") {
                                            KsbOutlineButton(
                                                text = "终结考试",
                                                borderColor = palette.error,
                                                contentColor = palette.error,
                                                onClick = { terminateTarget = exam }
                                            )
                                        }
                                    }
                                }
                            }
                        }
                    }
                } else {
                    if (submissions.isEmpty()) {
                        item {
                            KsbEmptyView(
                                icon = Icons.Default.Assignment,
                                title = "暂无交卷记录",
                                subtitle = "完成一场在线考试后，成绩单会自动沉淀在这里"
                            )
                        }
                    } else {
                        items(submissions, key = { it.id }) { sub ->
                            val acc = sub.accuracy ?: if (sub.totalQuestions > 0) (sub.correctCount * 100.0 / sub.totalQuestions) else 0.0
                            KsbCard(modifier = Modifier.clickable { onOpenReport(sub.id) }) {
                                Row(
                                    modifier = Modifier.fillMaxWidth(),
                                    horizontalArrangement = Arrangement.SpaceBetween,
                                    verticalAlignment = Alignment.CenterVertically
                                ) {
                                    Column(modifier = Modifier.weight(1f)) {
                                        Text(
                                            text = sub.examTitle ?: "考试成绩单",
                                            fontSize = 15.sp,
                                            fontWeight = FontWeight.Bold,
                                            color = palette.textPrimary
                                        )
                                        Spacer(modifier = Modifier.height(2.dp))
                                        Text(
                                            text = "正确率 ${String.format(Locale.US, "%.1f", acc)}% · 对 ${sub.correctCount}/${sub.totalQuestions} 题 · 异常 ${sub.tabSwitchCount} 次",
                                            fontSize = 12.sp,
                                            color = palette.textSecondary
                                        )
                                    }
                                    Column(horizontalAlignment = Alignment.End) {
                                        Text(
                                            text = "${sub.score} 分",
                                            fontSize = 18.sp,
                                            fontWeight = FontWeight.ExtraBold,
                                            color = if (sub.isPassed) palette.success else palette.error
                                        )
                                        KsbBadge(
                                            text = if (sub.isPassed) "及格" else "未及格",
                                            containerColor = if (sub.isPassed) palette.successBg else palette.errorBg,
                                            contentColor = if (sub.isPassed) palette.success else palette.error
                                        )
                                    }
                                }
                            }
                        }
                    }
                }
            }
            }
        }
    }

    if (showCreateDialog) {
        val currentRatio = if (strategy == "custom_ratio") {
            DifficultyRatioDto(
                easy = easyRatioText.toIntOrNull()?.coerceAtLeast(0) ?: 30,
                medium = mediumRatioText.toIntOrNull()?.coerceAtLeast(0) ?: 50,
                hard = hardRatioText.toIntOrNull()?.coerceAtLeast(0) ?: 20
            )
        } else null

        AlertDialog(
            onDismissRequest = { showCreateDialog = false },
            title = { Text("发起考试 / 智能组卷", fontWeight = FontWeight.Bold) },
            text = {
                Column(
                    modifier = Modifier.verticalScroll(rememberScrollState()),
                    verticalArrangement = Arrangement.spacedBy(10.dp)
                ) {
                    Row(
                        modifier = Modifier.horizontalScroll(rememberScrollState()),
                        horizontalArrangement = Arrangement.spacedBy(6.dp)
                    ) {
                        FilterChip(
                            selected = examType == "global",
                            onClick = {
                                examType = "global"
                                if (selectedBankId.isBlank()) selectedBankId = "all"
                            },
                            label = { Text("全服公开考试", fontSize = 11.sp) }
                        )
                        FilterChip(
                            selected = examType == "published",
                            onClick = {
                                examType = "published"
                                if (selectedBankId == "all" && banks.isNotEmpty()) selectedBankId = banks.first().id
                            },
                            label = { Text("组织发布考试", fontSize = 11.sp) }
                        )
                        FilterChip(
                            selected = examType == "mock",
                            onClick = {
                                examType = "mock"
                                if (selectedBankId == "all" && banks.isNotEmpty()) selectedBankId = banks.first().id
                            },
                            label = { Text("个人模拟测验", fontSize = 11.sp) }
                        )
                    }

                    Text("一键填充预设（点一下即配置全套参数）", fontSize = 11.sp, fontWeight = FontWeight.SemiBold, color = palette.brand)
                    Row(
                        modifier = Modifier.horizontalScroll(rememberScrollState()),
                        horizontalArrangement = Arrangement.spacedBy(6.dp)
                    ) {
                        quickPresets.forEach { preset ->
                            FilterChip(
                                selected = false,
                                onClick = {
                                    examType = preset.examType
                                    if (preset.examType == "global") {
                                        selectedBankId = "all"
                                    } else if (selectedBankId == "all" && banks.isNotEmpty()) {
                                        selectedBankId = banks.first().id
                                    }
                                    val cal = Calendar.getInstance()
                                    val dateStr = "${cal.get(Calendar.MONTH) + 1}月${cal.get(Calendar.DAY_OF_MONTH)}日"
                                    examTitle = if (preset.examType == "global") {
                                        "全服统考 · $dateStr ${preset.label.removePrefix("全服")}"
                                    } else {
                                        "$dateStr ${preset.label}"
                                    }
                                    useCustomCounts = false
                                    totalQuestionsText = preset.totalQuestions.toString()
                                    durationText = preset.durationMinutes.toString()
                                    strategy = preset.strategy
                                    maxTabText = preset.maxTabSwitches.toString()
                                    strictAntiCheat = preset.strictAntiCheat
                                    blockEmulator = preset.blockEmulator
                                    previewData = null
                                },
                                label = { Text(preset.label, fontSize = 11.sp) }
                            )
                        }
                    }

                    val chosenTitle = if (selectedBankId == "all") "全服公共题池（聚合全部公开题库）" else (banks.firstOrNull { it.id == selectedBankId }?.title ?: "请选择题库")
                    ExposedDropdownMenuBox(
                        expanded = bankMenuOpen,
                        onExpandedChange = { bankMenuOpen = !bankMenuOpen }
                    ) {
                        OutlinedTextField(
                            value = chosenTitle,
                            onValueChange = {},
                            readOnly = true,
                            label = { Text("来源题库") },
                            trailingIcon = { ExposedDropdownMenuDefaults.TrailingIcon(expanded = bankMenuOpen) },
                            modifier = Modifier
                                .fillMaxWidth()
                                .menuAnchor(MenuAnchorType.PrimaryNotEditable)
                        )
                        ExposedDropdownMenu(
                            expanded = bankMenuOpen,
                            onDismissRequest = { bankMenuOpen = false }
                        ) {
                            if (examType == "global") {
                                DropdownMenuItem(
                                    text = { Text("全服公共题池（聚合全部公开题库）") },
                                    onClick = {
                                        selectedBankId = "all"
                                        if (examTitle.isBlank()) examTitle = "全服在线综合统考"
                                        previewData = null
                                        bankMenuOpen = false
                                    }
                                )
                            }
                            banks.forEach { b ->
                                DropdownMenuItem(
                                    text = { Text("${b.title} (${b.questionCount}题)") },
                                    onClick = {
                                        selectedBankId = b.id
                                        if (examTitle.isBlank()) examTitle = "${b.title} 在线考核"
                                        previewData = null
                                        bankMenuOpen = false
                                    }
                                )
                            }
                        }
                    }

                    OutlinedTextField(
                        value = examTitle,
                        onValueChange = { examTitle = it },
                        label = { Text("考试标题") },
                        singleLine = true,
                        modifier = Modifier.fillMaxWidth()
                    )

                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.SpaceBetween,
                        verticalAlignment = Alignment.CenterVertically
                    ) {
                        Text("按各题型分别指定题数", fontSize = 12.sp, fontWeight = FontWeight.SemiBold, color = palette.textPrimary)
                        Switch(
                            checked = useCustomCounts,
                            onCheckedChange = { useCustomCounts = it; previewData = null }
                        )
                    }

                    if (!useCustomCounts) {
                        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                            OutlinedTextField(
                                value = totalQuestionsText,
                                onValueChange = {
                                    totalQuestionsText = it.filter { c -> c.isDigit() }
                                    previewData = null
                                },
                                label = { Text("抽题数") },
                                singleLine = true,
                                modifier = Modifier.weight(1f)
                            )
                            OutlinedTextField(
                                value = durationText,
                                onValueChange = { durationText = it.filter { c -> c.isDigit() } },
                                label = { Text("时长(分钟)") },
                                singleLine = true,
                                modifier = Modifier.weight(1f)
                            )
                            OutlinedTextField(
                                value = maxTabText,
                                onValueChange = { maxTabText = it.filter { c -> c.isDigit() } },
                                label = { Text("限违规次") },
                                singleLine = true,
                                modifier = Modifier.weight(1f)
                            )
                        }
                    } else {
                        Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                            listOf("single" to "单选", "multiple" to "多选", "boolean" to "判断", "fill" to "填空", "short" to "简答").forEach { (k, lbl) ->
                                OutlinedTextField(
                                    value = customTypeCounts[k] ?: "0",
                                    onValueChange = {
                                        customTypeCounts[k] = it.filter { c -> c.isDigit() }
                                        previewData = null
                                    },
                                    label = { Text(lbl, fontSize = 11.sp) },
                                    singleLine = true,
                                    modifier = Modifier.weight(1f)
                                )
                            }
                        }
                        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                            OutlinedTextField(
                                value = durationText,
                                onValueChange = { durationText = it.filter { c -> c.isDigit() } },
                                label = { Text("时长(分钟)") },
                                singleLine = true,
                                modifier = Modifier.weight(1f)
                            )
                            OutlinedTextField(
                                value = maxTabText,
                                onValueChange = { maxTabText = it.filter { c -> c.isDigit() } },
                                label = { Text("限违规次") },
                                singleLine = true,
                                modifier = Modifier.weight(1f)
                            )
                        }
                    }

                    Text("考场截止时间", fontSize = 12.sp, fontWeight = FontWeight.Bold, color = palette.textPrimary)
                    Row(
                        modifier = Modifier.horizontalScroll(rememberScrollState()),
                        horizontalArrangement = Arrangement.spacedBy(6.dp)
                    ) {
                        END_WINDOW_OPTIONS.forEach { (mins, label) ->
                            FilterChip(
                                selected = endWindowOpt == mins,
                                onClick = { endWindowOpt = mins },
                                label = { Text(label, fontSize = 11.sp) }
                            )
                        }
                    }

                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.SpaceBetween,
                        verticalAlignment = Alignment.CenterVertically
                    ) {
                        Text("禁止虚拟机 / 模拟器参考", fontSize = 12.sp, fontWeight = FontWeight.SemiBold, color = palette.error)
                        Switch(checked = blockEmulator, onCheckedChange = { blockEmulator = it })
                    }
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.SpaceBetween,
                        verticalAlignment = Alignment.CenterVertically
                    ) {
                        Text("严格防小窗 / 分屏 / 失焦监测", fontSize = 12.sp, color = palette.textPrimary)
                        Switch(checked = strictAntiCheat, onCheckedChange = { strictAntiCheat = it })
                    }

                    Text("组卷策略", fontSize = 12.sp, fontWeight = FontWeight.Bold, color = palette.textPrimary)
                    Row(
                        modifier = Modifier.horizontalScroll(rememberScrollState()),
                        horizontalArrangement = Arrangement.spacedBy(6.dp)
                    ) {
                        ASSEMBLY_STRATEGIES.forEach { (key, label) ->
                            FilterChip(
                                selected = strategy == key,
                                onClick = {
                                    strategy = key
                                    previewData = null
                                },
                                label = { Text(label, fontSize = 11.sp) }
                            )
                        }
                    }

                    if (strategy == "custom_ratio") {
                        Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                            OutlinedTextField(
                                value = easyRatioText,
                                onValueChange = { easyRatioText = it.filter { c -> c.isDigit() }; previewData = null },
                                label = { Text("简%", fontSize = 11.sp) },
                                singleLine = true,
                                modifier = Modifier.weight(1f)
                            )
                            OutlinedTextField(
                                value = mediumRatioText,
                                onValueChange = { mediumRatioText = it.filter { c -> c.isDigit() }; previewData = null },
                                label = { Text("中%", fontSize = 11.sp) },
                                singleLine = true,
                                modifier = Modifier.weight(1f)
                            )
                            OutlinedTextField(
                                value = hardRatioText,
                                onValueChange = { hardRatioText = it.filter { c -> c.isDigit() }; previewData = null },
                                label = { Text("难%", fontSize = 11.sp) },
                                singleLine = true,
                                modifier = Modifier.weight(1f)
                            )
                        }
                    }

                    Text("最低星级门槛", fontSize = 12.sp, fontWeight = FontWeight.Bold, color = palette.textPrimary)
                    Row(
                        modifier = Modifier.horizontalScroll(rememberScrollState()),
                        horizontalArrangement = Arrangement.spacedBy(6.dp)
                    ) {
                        EXAM_MIN_STAR_OPTIONS.forEach { (star, label) ->
                            FilterChip(
                                selected = minStarRating == star,
                                onClick = {
                                    minStarRating = star
                                    previewData = null
                                },
                                label = { Text(label, fontSize = 11.sp) }
                            )
                        }
                    }

                    KsbOutlineButton(
                        text = if (previewLoading) "预演计算中..." else "实时预演组卷配比",
                        enabled = selectedBankId.isNotBlank() && !previewLoading,
                        modifier = Modifier.fillMaxWidth(),
                        onClick = {
                            previewLoading = true
                            scope.launch {
                                try {
                                    val customCountsMap = if (useCustomCounts) {
                                        customTypeCounts.mapValues { it.value.toIntOrNull()?.coerceAtLeast(0) ?: 0 }.filterValues { it > 0 }
                                    } else null
                                    val targetTotal = if (customCountsMap != null) customCountsMap.values.sum().coerceAtLeast(1) else (totalQuestionsText.toIntOrNull()?.coerceIn(1, 200) ?: 20)
                                    previewData = viewModel.api().previewExamAssembly(
                                        ExamAssemblyPreviewRequest(
                                            bankId = selectedBankId,
                                            examType = examType,
                                            isGlobal = examType == "global",
                                            totalQuestions = targetTotal,
                                            counts = customCountsMap,
                                            strategy = strategy,
                                            difficultyRatio = currentRatio,
                                            minStarRating = minStarRating
                                        )
                                    )
                                } catch (e: Exception) {
                                    errorMsg = ApiClient.parseError(e)
                                } finally {
                                    previewLoading = false
                                }
                            }
                        }
                    )

                    previewData?.let { pv ->
                        val dist = pv.projected.meta.actualDistribution
                        KsbBanner(
                            text = "预计实抽 ${pv.projected.totalPicked} 题：简${dist.easy} / 中${dist.medium} / 难${dist.hard}（均难 ${dist.avgDifficulty}）",
                            isError = false
                        )
                    }
                }
            },
            confirmButton = {
                KsbPrimaryButton(
                    text = when (examType) {
                        "global" -> "发布全服考试"
                        "published" -> "发布考试"
                        else -> "生成并开考"
                    },
                    loading = creating,
                    enabled = (examType == "global" || selectedBankId.isNotBlank()) && examTitle.trim().isNotEmpty(),
                    onClick = {
                        creating = true
                        scope.launch {
                            try {
                                val customCountsMap = if (useCustomCounts) {
                                    customTypeCounts.mapValues { it.value.toIntOrNull()?.coerceAtLeast(0) ?: 0 }.filterValues { it > 0 }
                                } else null
                                val targetTotal = if (customCountsMap != null) customCountsMap.values.sum().coerceAtLeast(1) else (totalQuestionsText.toIntOrNull()?.coerceIn(1, 200) ?: 20)
                                val created = viewModel.api().createExam(
                                    CreateExamRequest(
                                        bankId = selectedBankId,
                                        title = examTitle.trim(),
                                        examType = examType,
                                        isGlobal = examType == "global",
                                        totalQuestions = targetTotal,
                                        counts = customCountsMap,
                                        durationMinutes = durationText.toIntOrNull()?.coerceIn(1, 600) ?: 45,
                                        endsAt = computeEndsAtIso(endWindowOpt),
                                        maxTabSwitches = maxTabText.toIntOrNull()?.coerceIn(0, 50) ?: 5,
                                        blockEmulator = blockEmulator,
                                        strictAntiCheat = strictAntiCheat,
                                        autoSubmitOnCheat = true,
                                        strategy = strategy,
                                        difficultyRatio = currentRatio,
                                        minStarRating = minStarRating
                                    )
                                )
                                showCreateDialog = false
                                loadAll()
                                if (examType == "mock") {
                                    onTakeExam(created.shareCode)
                                } else {
                                    statusMsg = "考场已发布，分享码：${created.shareCode}"
                                }
                            } catch (e: Exception) {
                                errorMsg = ApiClient.parseError(e)
                            } finally {
                                creating = false
                            }
                        }
                    }
                )
            },
            dismissButton = {
                TextButton(onClick = { showCreateDialog = false }) { Text("取消") }
            }
        )
    }

    terminateTarget?.let { target ->
        AlertDialog(
            onDismissRequest = { terminateTarget = null },
            containerColor = palette.card,
            title = { Text("确认主动终结考试", fontWeight = FontWeight.Bold) },
            text = {
                Text(
                    "确认立即终结「${target.title}」吗？\n考场将立刻关闭，正在答题中的考生将按最新作答自动结算并交卷。",
                    fontSize = 13.sp,
                    color = palette.textSecondary
                )
            },
            confirmButton = {
                KsbPrimaryButton(
                    text = "立即终结并收卷",
                    loading = terminating,
                    containerColor = palette.error,
                    onClick = {
                        terminating = true
                        scope.launch {
                            try {
                                val res = viewModel.api().terminateExam(target.id)
                                terminateTarget = null
                                statusMsg = "已终结考场（自动收卷 ${res.terminatedCount} 人）"
                                loadAll()
                            } catch (e: Exception) {
                                errorMsg = ApiClient.parseError(e)
                            } finally {
                                terminating = false
                            }
                        }
                    }
                )
            },
            dismissButton = {
                TextButton(onClick = { terminateTarget = null }) { Text("取消") }
            }
        )
    }

    BuiltInShareDialog(
        visible = qrModalInfo != null && qrBitmap != null,
        dialogTitle = "考场内置分享 · 微信 / 小程序 / 系统分享",
        kindLabel = "考试",
        loading = false,
        info = qrModalInfo,
        posterBitmap = qrBitmap,
        saveFilePrefix = "PrismQ_Exam",
        onDismiss = { qrModalInfo = null },
        onFeedback = { statusMsg = it }
    )

    if (showSelfTestDialog) {
        SelfTestBuilderDialog(
            viewModel = viewModel,
            banks = banks,
            onDismiss = { showSelfTestDialog = false },
            onCreated = { code ->
                loadAll()
                onTakeExam(code)
            }
        )
    }

    leaderboardModal?.let { lb ->
        AlertDialog(
            onDismissRequest = { leaderboardModal = null },
            containerColor = palette.card,
            title = {
                Text(
                    "全服排行榜 · ${lb.examTitle}",
                    fontSize = 16.sp,
                    fontWeight = FontWeight.Bold,
                    color = palette.textPrimary
                )
            },
            text = {
                Column(
                    modifier = Modifier
                        .fillMaxWidth()
                        .verticalScroll(rememberScrollState()),
                    verticalArrangement = Arrangement.spacedBy(8.dp)
                ) {
                    Text(
                        text = "共 ${lb.totalParticipants} 人完成 · 满分 ${lb.totalScore.toInt()} · 及格线 ${lb.passScore.toInt()}" +
                            (lb.myRank?.let { " · 我的排名：第 $it 名" } ?: ""),
                        fontSize = 12.sp,
                        color = palette.brand,
                        fontWeight = FontWeight.SemiBold
                    )
                    if (lb.entries.isEmpty()) {
                        Text(
                            "暂无交卷记录，快来抢占全服第一名！",
                            fontSize = 12.sp,
                            color = palette.textSecondary
                        )
                    } else {
                        lb.entries.forEach { row ->
                            KsbCard(
                                containerColor = if (row.isMe) palette.brandSoft.copy(alpha = 0.6f) else palette.cardElevated,
                                contentPadding = PaddingValues(horizontal = 12.dp, vertical = 8.dp)
                            ) {
                                Row(
                                    modifier = Modifier.fillMaxWidth(),
                                    horizontalArrangement = Arrangement.SpaceBetween,
                                    verticalAlignment = Alignment.CenterVertically
                                ) {
                                    Column(modifier = Modifier.weight(1f)) {
                                        Text(
                                            text = "#${row.rank}  ${row.participantName}" + if (row.isMe) " (我)" else "",
                                            fontSize = 13.sp,
                                            fontWeight = FontWeight.Bold,
                                            color = palette.textPrimary
                                        )
                                        Text(
                                            text = "正确率 ${row.accuracy}% · 用时 ${row.durationSeconds / 60}m${row.durationSeconds % 60}s",
                                            fontSize = 11.sp,
                                            color = palette.textSecondary
                                        )
                                    }
                                    Text(
                                        text = "${row.score} 分",
                                        fontSize = 15.sp,
                                        fontWeight = FontWeight.ExtraBold,
                                        color = if (row.isPassed) palette.success else palette.error
                                    )
                                }
                            }
                        }
                    }
                }
            },
            confirmButton = {
                TextButton(onClick = { leaderboardModal = null }) {
                    Text("关闭")
                }
            }
        )
    }
}
