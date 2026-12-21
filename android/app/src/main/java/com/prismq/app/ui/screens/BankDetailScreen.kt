package com.prismq.app.ui.screens

import android.app.Activity
import android.graphics.Bitmap
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.Image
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
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.filled.Assignment
import androidx.compose.material.icons.filled.AutoAwesome
import androidx.compose.material.icons.filled.Code
import androidx.compose.material.icons.filled.CloudUpload
import androidx.compose.material.icons.filled.ContentCopy
import androidx.compose.material.icons.filled.ContentCut
import androidx.compose.material.icons.filled.DeleteOutline
import androidx.compose.material.icons.filled.ErrorOutline
import androidx.compose.material.icons.filled.MenuBook
import androidx.compose.material.icons.filled.PlayArrow
import androidx.compose.material.icons.filled.QrCode2
import androidx.compose.material.icons.filled.Share
import androidx.compose.material.icons.filled.Shuffle
import androidx.compose.material.icons.filled.Star
import androidx.compose.material3.AlertDialog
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
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.LocalClipboardManager
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.lifecycle.compose.LocalLifecycleOwner
import com.prismq.app.BankAuditActivity
import com.prismq.app.data.model.AddBankShareMemberRequest
import com.prismq.app.data.model.AiRateBankRequest
import com.prismq.app.data.model.BankDetailResponse
import com.prismq.app.data.model.BankShareSettings
import com.prismq.app.data.model.CreateBankShareLinkRequest
import com.prismq.app.data.model.CreateExamRequest
import com.prismq.app.data.model.ShareQrInfoResponse
import com.prismq.app.data.model.UpdateBankShareMemberRequest
import com.prismq.app.data.model.UpdateBankShareRequest
import com.prismq.app.data.model.UpdateBankVisibilityRequest
import com.prismq.app.data.model.difficultyLabel
import com.prismq.app.data.model.questionTypeLabel
import com.prismq.app.data.model.sanitizeDisplayName
import com.prismq.app.data.remote.ApiClient
import com.prismq.app.ui.MainViewModel
import com.prismq.app.ui.components.BuiltInShareDialog
import com.prismq.app.ui.components.FormattedContentText
import com.prismq.app.ui.components.SelfTestBuilderDialog
import com.prismq.app.ui.components.KsbBadge
import com.prismq.app.ui.components.KsbBanner
import com.prismq.app.ui.components.KsbCard
import com.prismq.app.ui.components.KsbEmptyView
import com.prismq.app.ui.components.KsbLoadingView
import com.prismq.app.ui.components.KsbOutlineButton
import com.prismq.app.ui.components.KsbPrimaryButton
import com.prismq.app.ui.components.KsbPullRefreshBox
import com.prismq.app.ui.theme.KsbTheme
import com.prismq.app.util.QrShareUtil
import kotlinx.coroutines.launch
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import java.util.TimeZone

private fun daysAheadIso(days: Int?): String? {
    if (days == null || days <= 0) return null
    val fmt = SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ss.SSS'Z'", Locale.US)
    fmt.timeZone = TimeZone.getTimeZone("UTC")
    return fmt.format(Date(System.currentTimeMillis() + days.toLong() * 86_400_000L))
}

private val QUESTION_TYPES = listOf("single", "multiple", "boolean", "fill", "short")
private val DIFFICULTY_TIERS = listOf("" to "全部难度", "easy" to "简单", "medium" to "中等", "hard" to "较难")
private val MIN_STAR_OPTIONS = listOf(0 to "全部星级", 3 to "≥3★", 4 to "≥4★", 5 to "5★精选")

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun BankDetailScreen(
    bankId: String,
    viewModel: MainViewModel,
    onBack: () -> Unit,
    onStartPractice: (
        bankId: String,
        mode: String,
        recite: Boolean,
        chapterId: String?,
        type: String?,
        difficultyTier: String?,
        minStar: Int
    ) -> Unit,
    onOpenImport: (bankId: String) -> Unit,
    onExamCreated: (shareCode: String) -> Unit
) {
    val palette = KsbTheme.colors
    val context = LocalContext.current
    val clipboard = LocalClipboardManager.current
    val scope = rememberCoroutineScope()
    val lifecycleOwner = LocalLifecycleOwner.current

    var detail by remember { mutableStateOf<BankDetailResponse?>(null) }
    var selectedChapterId by remember { mutableStateOf("") }
    var selectedType by remember { mutableStateOf("") }
    var selectedDifficultyTier by remember { mutableStateOf("") }
    var selectedMinStar by remember { mutableIntStateOf(0) }

    var loading by remember { mutableStateOf(true) }
    var isRefreshing by remember { mutableStateOf(false) }
    var errorMsg by remember { mutableStateOf<String?>(null) }
    var statusMsg by remember { mutableStateOf<String?>(null) }
    var showSelfTestDialog by remember { mutableStateOf(false) }

    // DeepSeek 分批打分状态
    var ratingRunning by remember { mutableStateOf(false) }
    var ratingStopRequested by remember { mutableStateOf(false) }
    var ratingDoneCount by remember { mutableIntStateOf(0) }
    var ratingTotalTarget by remember { mutableIntStateOf(0) }
    var singleRatingId by remember { mutableStateOf<String?>(null) }

    // 统一分享与协作设置弹窗
    var showShareDialog by remember { mutableStateOf(false) }
    var shareSettings by remember { mutableStateOf<BankShareSettings?>(null) }
    var shareLoading by remember { mutableStateOf(false) }
    var sharePasswordInput by remember { mutableStateOf("") }
    var knownMainPassword by remember { mutableStateOf("") }
    var shareMaxUsesInput by remember { mutableStateOf("") }
    var inviteAccountInput by remember { mutableStateOf("") }
    var inviteRoleInput by remember { mutableStateOf("viewer") }
    var newLinkLabel by remember { mutableStateOf("") }
    var newLinkRole by remember { mutableStateOf("viewer") }
    var newLinkOneTime by remember { mutableStateOf(false) }
    var newLinkChapterIds by remember { mutableStateOf<List<String>>(emptyList()) }
    var shareDialogMsg by remember { mutableStateOf<String?>(null) }
    var shareDialogErr by remember { mutableStateOf<String?>(null) }

    // 题库二维码 / 微信分享弹窗与代码格式化状态
    var showQrModal by remember { mutableStateOf(false) }
    var qrLoading by remember { mutableStateOf(false) }
    var qrInfo by remember { mutableStateOf<ShareQrInfoResponse?>(null) }
    var qrBitmap by remember { mutableStateOf<Bitmap?>(null) }
    var formattingCode by remember { mutableStateOf(false) }

    fun loadDetail(silent: Boolean = false, fromPull: Boolean = false) {
        scope.launch {
            if (fromPull) isRefreshing = true
            else if (!silent && detail == null) loading = true
            errorMsg = null
            try {
                val res = viewModel.api().getBankDetail(
                    id = bankId,
                    chapterId = selectedChapterId.ifEmpty { null },
                    type = selectedType.ifEmpty { null },
                    difficultyTier = selectedDifficultyTier.ifEmpty { null },
                    minStar = if (selectedMinStar > 0) selectedMinStar else null
                )
                detail = res
                if (res.bank.isSharedWithMe && res.bank.hasUpdate) {
                    statusMsg = "原题库已实时同步最新内容（v${res.bank.contentVersion}）：${res.bank.lastChangeSummary.ifBlank { "题库内容已更新" }}"
                    viewModel.ackSharedBankUpdate(bankId)
                }
            } catch (e: Exception) {
                errorMsg = ApiClient.parseError(e)
            } finally {
                loading = false
                isRefreshing = false
            }
        }
    }

    LaunchedEffect(bankId, selectedChapterId, selectedType, selectedDifficultyTier, selectedMinStar) {
        loadDetail(silent = false)
    }

    val bankAuditLauncher = rememberLauncherForActivityResult(
        contract = ActivityResultContracts.StartActivityForResult()
    ) { result ->
        if (result.resultCode == Activity.RESULT_OK) {
            statusMsg = "AI 校题修正已合并入库，题库已刷新。"
            loadDetail(silent = false)
        }
    }

    DisposableEffect(lifecycleOwner, bankId, selectedChapterId, selectedType, selectedDifficultyTier, selectedMinStar) {
        val observer = LifecycleEventObserver { _, event ->
            if (event == Lifecycle.Event.ON_RESUME && detail != null && !ratingRunning) {
                loadDetail(silent = true)
            }
        }
        lifecycleOwner.lifecycle.addObserver(observer)
        onDispose { lifecycleOwner.lifecycle.removeObserver(observer) }
    }

    fun startBatchedRating(onlyUnrated: Boolean) {
        val currentStats = detail?.stats
        val target = if (onlyUnrated) {
            ((currentStats?.totalCount ?: detail?.questions?.size ?: 0) - (currentStats?.ratedCount ?: 0)).coerceAtLeast(0)
        } else {
            currentStats?.totalCount ?: detail?.questions?.size ?: 0
        }
        if (target <= 0 && onlyUnrated) {
            statusMsg = "当前题库已全部完成星级与难度评级。"
            return
        }

        ratingRunning = true
        ratingStopRequested = false
        ratingDoneCount = 0
        ratingTotalTarget = target
        errorMsg = null
        statusMsg = null

        scope.launch {
            var totalRated = 0
            var offset = 0
            var lastModel = ""
            var lastRemaining = 0
            val batchLimit = 20

            try {
                for (round in 0 until 50) {
                    if (ratingStopRequested) break
                    val res = viewModel.api().rateBankQuestions(
                        AiRateBankRequest(
                            bankId = bankId,
                            onlyUnrated = onlyUnrated,
                            limit = batchLimit,
                            offset = if (onlyUnrated) 0 else offset
                        )
                    )
                    totalRated += res.ratedCount
                    if (res.modelUsed.isNotBlank()) lastModel = res.modelUsed
                    lastRemaining = res.remainingUnrated
                    ratingDoneCount = if (onlyUnrated) {
                        totalRated
                    } else {
                        minOf(target, offset + res.processedCount)
                    }

                    // 每批落库后立即刷新 UI 统计与题卡
                    detail = viewModel.api().getBankDetail(
                        id = bankId,
                        chapterId = selectedChapterId.ifEmpty { null },
                        type = selectedType.ifEmpty { null },
                        difficultyTier = selectedDifficultyTier.ifEmpty { null },
                        minStar = if (selectedMinStar > 0) selectedMinStar else null
                    )

                    if (ratingStopRequested) break
                    if (res.ratedCount == 0 && res.processedCount == 0) break
                    if (onlyUnrated) {
                        if (res.remainingUnrated == 0 || res.ratedCount == 0) break
                    } else {
                        offset += res.processedCount
                        if (res.processedCount < batchLimit || offset >= target) break
                    }
                }

                statusMsg = when {
                    ratingStopRequested -> "已暂停评级（已成功保存 $totalRated 题，下次可继续补评）。"
                    totalRated == 0 && onlyUnrated -> "当前题库全部题目均已完成星级与难度评级。"
                    else -> "DeepSeek ($lastModel) 已完成 $totalRated 题评级并保存${if (lastRemaining > 0) "，剩余 $lastRemaining 题" else "，全库均已评级"}。"
                }
            } catch (e: Exception) {
                val msg = ApiClient.parseError(e)
                errorMsg = if (totalRated > 0) "已保存 $totalRated 题，本轮中断：$msg" else msg
                loadDetail()
            } finally {
                ratingRunning = false
            }
        }
    }

    fun openShareSheet() {
        showShareDialog = true
        shareLoading = true
        shareDialogErr = null
        shareDialogMsg = null
        scope.launch {
            try {
                val res = viewModel.api().getBankShareSettings(bankId)
                shareSettings = res
                shareMaxUsesInput = res.shareMaxUses?.toString() ?: ""
            } catch (e: Exception) {
                shareDialogErr = ApiClient.parseError(e)
            } finally {
                shareLoading = false
            }
        }
    }

    fun openQrPoster(specificCode: String? = null) {
        showQrModal = true
        qrLoading = true
        scope.launch {
            try {
                val info = viewModel.api().getBankShareQr(bankId, specificCode)
                qrInfo = info
                qrBitmap = QrShareUtil.generateSharePosterBitmap(
                    qrContent = info.shareUrl,
                    title = info.title,
                    shareCode = info.shareCode,
                    subtitle = "共 ${info.questionCount} 道题 · 微信扫码直达小程序",
                    wxacodeDataUrl = info.wxacodeDataUrl
                )
            } catch (e: Exception) {
                errorMsg = ApiClient.parseError(e)
                showQrModal = false
            } finally {
                qrLoading = false
            }
        }
    }

    Scaffold(
        containerColor = palette.canvas,
        topBar = {
            TopAppBar(
                colors = TopAppBarDefaults.topAppBarColors(containerColor = palette.card),
                title = {
                    Text(
                        text = detail?.bank?.title ?: "题库详情",
                        fontSize = 16.sp,
                        fontWeight = FontWeight.Bold,
                        color = palette.textPrimary,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis
                    )
                },
                navigationIcon = {
                    IconButton(onClick = onBack) {
                        Icon(Icons.AutoMirrored.Filled.ArrowBack, contentDescription = "返回", tint = palette.textPrimary)
                    }
                },
                actions = {
                    val b = detail?.bank
                    if (b != null) {
                        val canManage = b.canManageShare ?: (b.canEdit && !b.isSharedWithMe)
                        val isChapterScoped = b.allowedChapterIds.isNotEmpty()
                        if (b.canEdit && !isChapterScoped) {
                            IconButton(
                                enabled = !formattingCode,
                                onClick = {
                                    formattingCode = true
                                    scope.launch {
                                        try {
                                            val res = viewModel.api().formatBankCode(bankId)
                                            statusMsg = if (res.formattedCount > 0) {
                                                "已扫描 ${res.scannedCount} 题，规范了 ${res.formattedCount} 道代码题格式。"
                                            } else {
                                                "已扫描 ${res.scannedCount} 题，代码格式均已规范。"
                                            }
                                            loadDetail(silent = true)
                                        } catch (e: Exception) {
                                            errorMsg = ApiClient.parseError(e)
                                        } finally {
                                            formattingCode = false
                                        }
                                    }
                                }
                            ) {
                                Icon(Icons.Default.Code, contentDescription = "规范代码格式", tint = palette.brand)
                            }
                        }
                        if (b.visibility == "public" || canManage) {
                            IconButton(onClick = { openQrPoster() }) {
                                Icon(Icons.Default.QrCode2, contentDescription = "二维码与微信分享", tint = palette.brand)
                            }
                        }
                        if (canManage) {
                            IconButton(onClick = { openShareSheet() }) {
                                Icon(Icons.Default.Share, contentDescription = "分享与协作", tint = palette.ai)
                            }
                        }
                    }
                }
            )
        }
    ) { innerPad ->
        if (loading && detail == null) {
            Box(modifier = Modifier.padding(innerPad).fillMaxSize()) {
                KsbLoadingView("正在加载题库详情...")
            }
            return@Scaffold
        }

        val currentDetail = detail
        if (currentDetail == null) {
            Box(modifier = Modifier.padding(innerPad).padding(16.dp).fillMaxSize()) {
                KsbBanner(text = errorMsg ?: "无法加载该题库", isError = true)
            }
            return@Scaffold
        }

        val bank = currentDetail.bank
        val canManageShare = bank.canManageShare ?: (bank.canEdit && !bank.isSharedWithMe)
        val isChapterScoped = bank.allowedChapterIds.isNotEmpty()
        val chapters = currentDetail.chapters
        val questions = currentDetail.questions
        val stats = currentDetail.stats
        val unratedCount = stats?.let { (it.totalCount - it.ratedCount).coerceAtLeast(0) } ?: 0

        KsbPullRefreshBox(
            isRefreshing = isRefreshing,
            onRefresh = { loadDetail(silent = true, fromPull = true) },
            modifier = Modifier
                .fillMaxSize()
                .padding(innerPad)
        ) {
            LazyColumn(
                modifier = Modifier.fillMaxSize(),
                contentPadding = PaddingValues(14.dp),
                verticalArrangement = Arrangement.spacedBy(12.dp)
            ) {
            if (errorMsg != null) {
                item { KsbBanner(text = errorMsg!!, isError = true) }
            }
            if (statusMsg != null) {
                item { KsbBanner(text = statusMsg!!, isError = false) }
            }

            // 题库摘要卡
            item {
                KsbCard {
                    Row(
                        horizontalArrangement = Arrangement.spacedBy(6.dp),
                        verticalAlignment = Alignment.CenterVertically
                    ) {
                        KsbBadge(text = bank.category.ifBlank { "默认分类" })
                        KsbBadge(
                            text = if (bank.visibility == "public") "公开共享" else "个人私有",
                            containerColor = if (bank.visibility == "public") palette.successBg else palette.cardElevated,
                            contentColor = if (bank.visibility == "public") palette.success else palette.textSecondary
                        )
                        if (bank.isSharedWithMe) {
                            KsbBadge(text = "快捷方式 · 实时同步", containerColor = palette.aiBg, contentColor = palette.ai)
                        }
                        if (bank.shareRole == "editor") {
                            KsbBadge(text = "协作编辑", containerColor = palette.aiBg, contentColor = palette.ai)
                        }
                        if (isChapterScoped) {
                            KsbBadge(text = "限定 ${bank.allowedChapterIds.size} 章", containerColor = palette.warningBg, contentColor = palette.warning)
                        }
                    }
                    Spacer(modifier = Modifier.height(8.dp))
                    Text(bank.title, fontSize = 18.sp, fontWeight = FontWeight.ExtraBold, color = palette.textPrimary)
                    Spacer(modifier = Modifier.height(4.dp))
                    Text(
                        text = bank.description.ifBlank { "暂无简介说明" },
                        fontSize = 12.sp,
                        color = palette.textSecondary
                    )
                    Spacer(modifier = Modifier.height(2.dp))
                    Text(
                        text = "创建者：${sanitizeDisplayName(bank.ownerName, "匿名")} · 共 ${stats?.totalCount ?: questions.size} 题",
                        fontSize = 12.sp,
                        color = palette.textMuted
                    )
                    Spacer(modifier = Modifier.height(12.dp))

                    Row(horizontalArrangement = Arrangement.spacedBy(8.dp), modifier = Modifier.fillMaxWidth()) {
                        if (bank.canEdit) {
                            if (!isChapterScoped) {
                                KsbPrimaryButton(
                                    text = "导题 / AI 洗题",
                                    onClick = { onOpenImport(bank.id) },
                                    modifier = Modifier.weight(1f)
                                )
                                KsbOutlineButton(
                                    text = "AI 校题",
                                    borderColor = palette.ai,
                                    contentColor = palette.ai,
                                    onClick = {
                                        bankAuditLauncher.launch(
                                            BankAuditActivity.createIntent(
                                                context = context,
                                                bankId = bank.id,
                                                bankTitle = bank.title,
                                                totalQuestions = stats?.totalCount ?: questions.size
                                            )
                                        )
                                    }
                                )
                            }
                            if (canManageShare) {
                                KsbOutlineButton(
                                    text = "分享与协作",
                                    borderColor = palette.ai,
                                    contentColor = palette.ai,
                                    onClick = { openShareSheet() }
                                )
                                KsbOutlineButton(
                                    text = if (bank.visibility == "public") "转私有" else "公开",
                                    onClick = {
                                        scope.launch {
                                            try {
                                                val nextVis = if (bank.visibility == "public") "private" else "public"
                                                viewModel.api().updateBankVisibility(
                                                    bank.id,
                                                    UpdateBankVisibilityRequest(nextVis)
                                                )
                                                loadDetail()
                                            } catch (e: Exception) {
                                                errorMsg = ApiClient.parseError(e)
                                            }
                                        }
                                    }
                                )
                            } else if (bank.isSharedWithMe) {
                                KsbOutlineButton(
                                    text = "移出共享",
                                    borderColor = palette.error,
                                    contentColor = palette.error,
                                    onClick = {
                                        scope.launch {
                                            try {
                                                viewModel.api().unsubscribeBank(bank.id)
                                                onBack()
                                            } catch (e: Exception) {
                                                errorMsg = ApiClient.parseError(e)
                                            }
                                        }
                                    }
                                )
                            }
                        } else {
                            KsbPrimaryButton(
                                text = if (bank.isSharedWithMe) "已在共享列表" else "加入共享学习",
                                enabled = !bank.isSharedWithMe,
                                modifier = Modifier.weight(1f),
                                onClick = {
                                    scope.launch {
                                        try {
                                            viewModel.api().subscribeBank(bank.id)
                                            statusMsg = "已零副本加入「共享给我」，原题库更新将实时同步"
                                            loadDetail()
                                        } catch (e: Exception) {
                                            errorMsg = ApiClient.parseError(e)
                                        }
                                    }
                                }
                            )
                            KsbOutlineButton(
                                text = "克隆副本",
                                onClick = {
                                    scope.launch {
                                        try {
                                            val res = viewModel.api().cloneBank(bank.id)
                                            statusMsg = if (res.reused && res.message.isNotBlank()) {
                                                res.message
                                            } else {
                                                "已克隆到「我的题库」"
                                            }
                                            detail = viewModel.api().getBankDetail(res.id)
                                        } catch (e: Exception) {
                                            errorMsg = ApiClient.parseError(e)
                                        }
                                    }
                                }
                            )
                            if (bank.isSharedWithMe) {
                                KsbOutlineButton(
                                    text = "移出共享",
                                    borderColor = palette.error,
                                    contentColor = palette.error,
                                    onClick = {
                                        scope.launch {
                                            try {
                                                viewModel.api().unsubscribeBank(bank.id)
                                                onBack()
                                            } catch (e: Exception) {
                                                errorMsg = ApiClient.parseError(e)
                                            }
                                        }
                                    }
                                )
                            }
                        }
                    }
                }
            }

            // 六大刷题模式金刚格
            item {
                Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    Row(horizontalArrangement = Arrangement.spacedBy(8.dp), modifier = Modifier.fillMaxWidth()) {
                        PracticeModeCard(
                            icon = Icons.Default.PlayArrow,
                            title = "顺序刷题",
                            subtitle = if (bank.lastProgressIndex > 0) "续第${bank.lastProgressIndex + 1}题" else "按序攻克",
                            accent = palette.brand,
                            isPrimary = true,
                            modifier = Modifier.weight(1f),
                            onClick = {
                                onStartPractice(bank.id, "sequential", false, selectedChapterId.ifEmpty { null }, null, null, 0)
                            }
                        )
                        PracticeModeCard(
                            icon = Icons.Default.Shuffle,
                            title = "随机乱序",
                            subtitle = "乱序防死记",
                            accent = palette.ai,
                            modifier = Modifier.weight(1f),
                            onClick = {
                                onStartPractice(bank.id, "random", false, selectedChapterId.ifEmpty { null }, null, null, 0)
                            }
                        )
                        PracticeModeCard(
                            icon = Icons.Default.MenuBook,
                            title = "背题模式",
                            subtitle = "答案直显",
                            accent = palette.success,
                            modifier = Modifier.weight(1f),
                            onClick = {
                                onStartPractice(bank.id, "sequential", true, selectedChapterId.ifEmpty { null }, null, null, 0)
                            }
                        )
                    }
                    Row(horizontalArrangement = Arrangement.spacedBy(8.dp), modifier = Modifier.fillMaxWidth()) {
                        PracticeModeCard(
                            icon = Icons.Default.ContentCut,
                            title = "仅刷未斩",
                            subtitle = "跳过已掌握",
                            accent = Color(0xFF0D9488),
                            modifier = Modifier.weight(1f),
                            onClick = {
                                onStartPractice(bank.id, "unmastered", false, selectedChapterId.ifEmpty { null }, null, null, 0)
                            }
                        )
                        PracticeModeCard(
                            icon = Icons.Default.ErrorOutline,
                            title = "本库错题",
                            subtitle = "错题突破",
                            accent = palette.error,
                            modifier = Modifier.weight(1f),
                            onClick = {
                                onStartPractice(bank.id, "mistakes", false, null, null, null, 0)
                            }
                        )
                        PracticeModeCard(
                            icon = Icons.Default.Assignment,
                            title = "自测组卷",
                            subtitle = "自选单选/判断题量",
                            accent = palette.warning,
                            modifier = Modifier.weight(1f),
                            onClick = { showSelfTestDialog = true }
                        )
                    }
                    Text(
                        text = "提示：如需导出 Excel/Word、打印讲义或逐题新建编辑与章节管理，请使用网页端。",
                        fontSize = 11.sp,
                        color = palette.textMuted
                    )
                }
            }

            // DeepSeek 智能评级与题型/难度分布卡片
            if (stats != null) {
                item {
                    KsbCard {
                        Row(
                            modifier = Modifier.fillMaxWidth(),
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.SpaceBetween
                        ) {
                            Row(
                                verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.spacedBy(6.dp)
                            ) {
                                Icon(Icons.Default.AutoAwesome, contentDescription = null, tint = palette.ai, modifier = Modifier.size(18.dp))
                                Text("DeepSeek 智能评级", fontSize = 14.sp, fontWeight = FontWeight.Bold, color = palette.textPrimary)
                            }
                            KsbBadge(text = "已评 ${stats.ratedCount}/${stats.totalCount}")
                        }
                        Spacer(modifier = Modifier.height(8.dp))
                        Row(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically) {
                            KsbBadge(text = "均难度 ${stats.avgDifficulty}")
                            KsbBadge(
                                text = "均星级 ${if (stats.avgStarRating > 0) "${stats.avgStarRating}★" else "待评"}",
                                containerColor = palette.warningBg,
                                contentColor = palette.warning
                            )
                            Text(
                                text = "简${stats.difficultyCounts.easy} · 中${stats.difficultyCounts.medium} · 难${stats.difficultyCounts.hard}",
                                fontSize = 11.sp,
                                color = palette.textSecondary
                            )
                        }

                        if (ratingRunning) {
                            Spacer(modifier = Modifier.height(10.dp))
                            val prog = if (ratingTotalTarget > 0) {
                                ratingDoneCount.toFloat() / ratingTotalTarget
                            } else 0f
                            LinearProgressIndicator(
                                progress = { prog.coerceIn(0f, 1f) },
                                modifier = Modifier.fillMaxWidth().height(6.dp).clip(RoundedCornerShape(4.dp)),
                                color = palette.ai,
                                trackColor = palette.cardElevated
                            )
                            Spacer(modifier = Modifier.height(4.dp))
                            Row(
                                modifier = Modifier.fillMaxWidth(),
                                horizontalArrangement = Arrangement.SpaceBetween,
                                verticalAlignment = Alignment.CenterVertically
                            ) {
                                Text(
                                    "分批处理中：$ratingDoneCount / $ratingTotalTarget 题",
                                    fontSize = 11.sp,
                                    color = palette.ai,
                                    fontWeight = FontWeight.SemiBold
                                )
                                TextButton(onClick = { ratingStopRequested = true }) {
                                    Text("停止", fontSize = 12.sp, color = palette.error)
                                }
                            }
                        }

                        if (bank.canEdit && !isChapterScoped && stats.totalCount > 0) {
                            Spacer(modifier = Modifier.height(10.dp))
                            Row(horizontalArrangement = Arrangement.spacedBy(8.dp), modifier = Modifier.fillMaxWidth()) {
                                KsbPrimaryButton(
                                    text = if (unratedCount > 0) "DS 评未评题 ($unratedCount)" else "已全部评级",
                                    enabled = !ratingRunning && unratedCount > 0,
                                    loading = ratingRunning,
                                    containerColor = palette.ai,
                                    onClick = { startBatchedRating(onlyUnrated = true) },
                                    modifier = Modifier.weight(1f)
                                )
                                KsbOutlineButton(
                                    text = "全库重评",
                                    enabled = !ratingRunning,
                                    onClick = { startBatchedRating(onlyUnrated = false) }
                                )
                            }
                        }
                    }
                }

                // 题型分类胶囊栏 + 难度/星级筛选 + 一键按筛选刷题
                item {
                    KsbCard(contentPadding = PaddingValues(12.dp)) {
                        Text("按题型分类 & 难度/星级筛选", fontSize = 13.sp, fontWeight = FontWeight.Bold, color = palette.textPrimary)
                        Spacer(modifier = Modifier.height(8.dp))

                        Row(
                            modifier = Modifier.horizontalScroll(rememberScrollState()),
                            horizontalArrangement = Arrangement.spacedBy(6.dp)
                        ) {
                            FilterChip(
                                selected = selectedType.isEmpty(),
                                onClick = { selectedType = "" },
                                label = { Text("全部 (${stats.totalCount})", fontSize = 12.sp) },
                                colors = FilterChipDefaults.filterChipColors(
                                    selectedContainerColor = palette.brand,
                                    selectedLabelColor = Color.White
                                )
                            )
                            QUESTION_TYPES.forEach { qt ->
                                val cnt = stats.typeCounts[qt] ?: 0
                                val active = selectedType == qt
                                FilterChip(
                                    selected = active,
                                    onClick = { selectedType = if (active) "" else qt },
                                    label = { Text("${questionTypeLabel(qt)} ($cnt)", fontSize = 12.sp) },
                                    colors = FilterChipDefaults.filterChipColors(
                                        selectedContainerColor = palette.brand,
                                        selectedLabelColor = Color.White
                                    )
                                )
                            }
                        }

                        Spacer(modifier = Modifier.height(4.dp))
                        Row(
                            modifier = Modifier.horizontalScroll(rememberScrollState()),
                            horizontalArrangement = Arrangement.spacedBy(6.dp)
                        ) {
                            DIFFICULTY_TIERS.forEach { (tier, label) ->
                                FilterChip(
                                    selected = selectedDifficultyTier == tier,
                                    onClick = { selectedDifficultyTier = tier },
                                    label = { Text(label, fontSize = 11.sp) }
                                )
                            }
                            MIN_STAR_OPTIONS.forEach { (star, label) ->
                                FilterChip(
                                    selected = selectedMinStar == star,
                                    onClick = { selectedMinStar = star },
                                    label = { Text(label, fontSize = 11.sp) }
                                )
                            }
                        }

                        if (selectedType.isNotEmpty() || selectedDifficultyTier.isNotEmpty() || selectedMinStar > 0 || selectedChapterId.isNotEmpty()) {
                            Spacer(modifier = Modifier.height(8.dp))
                            Row(horizontalArrangement = Arrangement.spacedBy(8.dp), modifier = Modifier.fillMaxWidth()) {
                                KsbPrimaryButton(
                                    text = "按当前筛选专练 (${questions.size}题)",
                                    enabled = questions.isNotEmpty(),
                                    modifier = Modifier.weight(1f),
                                    onClick = {
                                        onStartPractice(
                                            bank.id,
                                            if (selectedType.isNotEmpty()) "type" else "sequential",
                                            false,
                                            selectedChapterId.ifEmpty { null },
                                            selectedType.ifEmpty { null },
                                            selectedDifficultyTier.ifEmpty { null },
                                            selectedMinStar
                                        )
                                    }
                                )
                                KsbOutlineButton(
                                    text = "重置",
                                    onClick = {
                                        selectedType = ""
                                        selectedDifficultyTier = ""
                                        selectedMinStar = 0
                                        selectedChapterId = ""
                                    }
                                )
                            }
                        }
                    }
                }
            }

            // 章节过滤芯片条
            if (chapters.isNotEmpty()) {
                item {
                    Row(
                        modifier = Modifier.horizontalScroll(rememberScrollState()),
                        horizontalArrangement = Arrangement.spacedBy(6.dp)
                    ) {
                        FilterChip(
                            selected = selectedChapterId.isEmpty(),
                            onClick = { selectedChapterId = "" },
                            label = { Text("全部章节", fontSize = 12.sp) }
                        )
                        chapters.forEach { ch ->
                            FilterChip(
                                selected = selectedChapterId == ch.id,
                                onClick = { selectedChapterId = ch.id },
                                label = { Text("${ch.title} (${ch.questionCount})", fontSize = 12.sp) }
                            )
                        }
                    }
                }
            }

            // 试题列表
            if (questions.isEmpty()) {
                item {
                    KsbEmptyView(
                        icon = Icons.Default.CloudUpload,
                        title = "当前筛选范围内暂无试题",
                        subtitle = "可调整上方筛选项或前往导题工作台导入试题",
                        actionText = if (bank.canEdit && !isChapterScoped) "立即导题" else null,
                        onAction = if (bank.canEdit && !isChapterScoped) { { onOpenImport(bank.id) } } else null
                    )
                }
            } else {
                itemsIndexed(questions, key = { _, q -> q.id }) { idx, q ->
                    KsbCard(contentPadding = PaddingValues(14.dp)) {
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
                                Text("#${idx + 1}", fontSize = 12.sp, fontWeight = FontWeight.Bold, color = palette.textSecondary)
                                KsbBadge(
                                    text = questionTypeLabel(q.type),
                                    containerColor = palette.brand,
                                    contentColor = Color.White
                                )
                                KsbBadge(
                                    text = difficultyLabel(q.difficulty),
                                    containerColor = when {
                                        q.difficulty >= 4 -> palette.errorBg
                                        q.difficulty <= 2 -> palette.successBg
                                        else -> palette.cardElevated
                                    },
                                    contentColor = when {
                                        q.difficulty >= 4 -> palette.error
                                        q.difficulty <= 2 -> palette.success
                                        else -> palette.textSecondary
                                    }
                                )
                                if (q.starRating > 0) {
                                    KsbBadge(
                                        text = "${q.starRating}★",
                                        containerColor = palette.warningBg,
                                        contentColor = palette.warning
                                    )
                                }
                                if (!q.chapterTitle.isNullOrBlank()) {
                                    KsbBadge(text = q.chapterTitle)
                                }
                                if (q.record != null && q.record.answeredCount > 0 && q.record.lastIsCorrect != null) {
                                    KsbBadge(
                                        text = if (q.record.lastIsCorrect) "已答对" else "已答错",
                                        containerColor = if (q.record.lastIsCorrect) palette.successBg else palette.errorBg,
                                        contentColor = if (q.record.lastIsCorrect) palette.success else palette.error
                                    )
                                }
                            }
                            if (bank.canEdit) {
                                IconButton(
                                    enabled = !ratingRunning && singleRatingId == null,
                                    onClick = {
                                        singleRatingId = q.id
                                        scope.launch {
                                            try {
                                                viewModel.api().rateBankQuestions(
                                                    AiRateBankRequest(
                                                        bankId = bank.id,
                                                        questionIds = listOf(q.id),
                                                        onlyUnrated = false
                                                    )
                                                )
                                                loadDetail()
                                            } catch (e: Exception) {
                                                errorMsg = ApiClient.parseError(e)
                                            } finally {
                                                singleRatingId = null
                                            }
                                        }
                                    },
                                    modifier = Modifier.size(30.dp)
                                ) {
                                    Icon(
                                        imageVector = Icons.Default.AutoAwesome,
                                        contentDescription = "DS 单题评级",
                                        tint = if (singleRatingId == q.id) palette.textMuted else palette.ai,
                                        modifier = Modifier.size(16.dp)
                                    )
                                }
                            }
                        }

                        Spacer(modifier = Modifier.height(6.dp))
                        FormattedContentText(
                            text = q.stem,
                            fontSize = 14.sp,
                            lineHeight = 20.sp,
                            fontWeight = FontWeight.Medium,
                            color = palette.textPrimary
                        )
                        if (q.options.isNotEmpty()) {
                            Spacer(modifier = Modifier.height(6.dp))
                            q.options.forEach { opt ->
                                FormattedContentText(
                                    text = "${opt.key}. ${opt.content}",
                                    fontSize = 12.sp,
                                    lineHeight = 18.sp,
                                    color = palette.textSecondary,
                                    modifier = Modifier.padding(vertical = 1.dp)
                                )
                            }
                        }
                        Spacer(modifier = Modifier.height(6.dp))
                        if (q.answer.contains("![") || q.answer.contains("```") || q.answer.contains('\n')) {
                            Text(
                                text = "答案：",
                                fontSize = 12.sp,
                                fontWeight = FontWeight.Bold,
                                color = palette.success
                            )
                            FormattedContentText(
                                text = q.answer,
                                fontSize = 12.sp,
                                lineHeight = 18.sp,
                                color = palette.success
                            )
                        } else {
                            Text(
                                text = "答案：${q.answer}",
                                fontSize = 12.sp,
                                fontWeight = FontWeight.Bold,
                                color = palette.success
                            )
                        }
                        if (q.ratingReason.isNotBlank()) {
                            Spacer(modifier = Modifier.height(3.dp))
                            Text(
                                text = "AI 评级：${q.ratingReason}",
                                fontSize = 11.sp,
                                color = palette.ai
                            )
                        }
                    }
                }
            }
        }
        }
    }

    if (showShareDialog) {
        val bankTitleStr = detail?.bank?.title ?: "题库"
        val bankChapters = detail?.chapters ?: emptyList()
        AlertDialog(
            onDismissRequest = { showShareDialog = false },
            title = { Text("分享与协作管理", fontWeight = FontWeight.Bold) },
            text = {
                Column(
                    modifier = Modifier.verticalScroll(rememberScrollState()),
                    verticalArrangement = Arrangement.spacedBy(10.dp)
                ) {
                    if (shareDialogErr != null) {
                        KsbBanner(text = shareDialogErr!!, isError = true)
                    }
                    if (shareDialogMsg != null) {
                        KsbBanner(text = shareDialogMsg!!, isError = false)
                    }
                    if (shareLoading && shareSettings == null) {
                        Text("正在加载分享设置...", fontSize = 12.sp, color = palette.textSecondary)
                    } else if (shareSettings != null) {
                        val s = shareSettings!!
                        Row(
                            modifier = Modifier.fillMaxWidth(),
                            horizontalArrangement = Arrangement.SpaceBetween,
                            verticalAlignment = Alignment.CenterVertically
                        ) {
                            Column(modifier = Modifier.weight(1f)) {
                                Text("开启主分享链接", fontSize = 13.sp, fontWeight = FontWeight.SemiBold)
                                Text(
                                    "已通过主码加入 ${s.mainLinkUsedCount} 人" +
                                        if (s.shareMaxUses != null) " / 上限 ${s.shareMaxUses} 人" else "",
                                    fontSize = 11.sp,
                                    color = palette.textMuted
                                )
                            }
                            Switch(
                                checked = s.shareEnabled,
                                onCheckedChange = { enabled ->
                                    scope.launch {
                                        try {
                                            shareSettings = viewModel.api().updateBankShareSettings(
                                                bankId,
                                                UpdateBankShareRequest(shareEnabled = enabled)
                                            )
                                            loadDetail(silent = true)
                                        } catch (e: Exception) {
                                            shareDialogErr = ApiClient.parseError(e)
                                        }
                                    }
                                }
                            )
                        }

                        if (s.shareEnabled && s.shareCode.isNotBlank()) {
                            Row(
                                modifier = Modifier.fillMaxWidth(),
                                horizontalArrangement = Arrangement.SpaceBetween,
                                verticalAlignment = Alignment.CenterVertically
                            ) {
                                Text("分享码：${s.shareCode}", fontSize = 14.sp, fontWeight = FontWeight.Bold, color = palette.brand)
                                Row {
                                    TextButton(onClick = {
                                        val inviteText = buildString {
                                            append("【棱题 PrismQ】《$bankTitleStr》\n")
                                            append("分享码：${s.shareCode}\n")
                                            if (knownMainPassword.isNotBlank()) {
                                                append("访问口令：$knownMainPassword\n")
                                            }
                                            append("打开链接预览并加入：${com.prismq.app.data.local.AppPreferences.FIXED_SERVER_URL}/s/${s.shareCode}")
                                        }
                                        clipboard.setText(AnnotatedString(inviteText))
                                        shareDialogMsg = "已复制完整邀请文案（${s.shareCode}）"
                                    }) {
                                        Icon(Icons.Default.ContentCopy, contentDescription = null, modifier = Modifier.size(14.dp))
                                        Text(" 复制邀请", fontSize = 12.sp)
                                    }
                                    TextButton(onClick = {
                                        openQrPoster()
                                    }) {
                                        Icon(Icons.Default.QrCode2, contentDescription = null, modifier = Modifier.size(14.dp))
                                        Text(" 二维码", fontSize = 12.sp)
                                    }
                                    TextButton(onClick = {
                                        scope.launch {
                                            try {
                                                shareSettings = viewModel.api().updateBankShareSettings(
                                                    bankId,
                                                    UpdateBankShareRequest(resetCode = true)
                                                )
                                                shareDialogMsg = "已重置分享码"
                                            } catch (e: Exception) {
                                                shareDialogErr = ApiClient.parseError(e)
                                            }
                                        }
                                    }) {
                                        Text("重置", fontSize = 12.sp)
                                    }
                                }
                            }

                            // 有效期快捷设置 & 人数上限
                            Text("主链接有效期与人数限制", fontSize = 11.sp, fontWeight = FontWeight.SemiBold, color = palette.textSecondary)
                            Row(
                                modifier = Modifier.horizontalScroll(rememberScrollState()),
                                horizontalArrangement = Arrangement.spacedBy(6.dp)
                            ) {
                                listOf(null to "永久", 1 to "1天", 7 to "7天", 30 to "30天").forEach { (days, label) ->
                                    FilterChip(
                                        selected = (days == null && s.shareExpiresAt == null),
                                        onClick = {
                                            scope.launch {
                                                try {
                                                    shareSettings = viewModel.api().updateBankShareSettings(
                                                        bankId,
                                                        UpdateBankShareRequest(shareExpiresAt = daysAheadIso(days) ?: "")
                                                    )
                                                    shareDialogMsg = if (days == null) "已设为永久有效" else "有效期已设为 $days 天"
                                                } catch (e: Exception) {
                                                    shareDialogErr = ApiClient.parseError(e)
                                                }
                                            }
                                        },
                                        label = { Text(label, fontSize = 11.sp) }
                                    )
                                }
                            }
                            Row(horizontalArrangement = Arrangement.spacedBy(6.dp), verticalAlignment = Alignment.CenterVertically) {
                                OutlinedTextField(
                                    value = shareMaxUsesInput,
                                    onValueChange = { shareMaxUsesInput = it.filter { ch -> ch.isDigit() } },
                                    label = { Text("人数上限（留空不限）", fontSize = 11.sp) },
                                    singleLine = true,
                                    modifier = Modifier.weight(1f)
                                )
                                KsbOutlineButton(
                                    text = "应用",
                                    onClick = {
                                        scope.launch {
                                            try {
                                                val maxVal = shareMaxUsesInput.trim().toIntOrNull()
                                                shareSettings = viewModel.api().updateBankShareSettings(
                                                    bankId,
                                                    UpdateBankShareRequest(shareMaxUses = maxVal)
                                                )
                                                shareDialogMsg = if (maxVal != null) "人数上限已设为 $maxVal 人" else "已解除人数限制"
                                            } catch (e: Exception) {
                                                shareDialogErr = ApiClient.parseError(e)
                                            }
                                        }
                                    }
                                )
                            }
                        }

                        Row(horizontalArrangement = Arrangement.spacedBy(6.dp), verticalAlignment = Alignment.CenterVertically) {
                            OutlinedTextField(
                                value = sharePasswordInput,
                                onValueChange = { sharePasswordInput = it },
                                label = { Text(if (s.hasSharePassword) "修改口令（已设口令）" else "设置访问口令（可选）", fontSize = 11.sp) },
                                singleLine = true,
                                modifier = Modifier.weight(1f)
                            )
                            KsbOutlineButton(
                                text = "保存",
                                onClick = {
                                    scope.launch {
                                        try {
                                            val pwd = sharePasswordInput.trim()
                                            shareSettings = viewModel.api().updateBankShareSettings(
                                                bankId,
                                                UpdateBankShareRequest(sharePassword = pwd)
                                            )
                                            knownMainPassword = pwd
                                            sharePasswordInput = ""
                                            shareDialogMsg = "分享口令已更新"
                                        } catch (e: Exception) {
                                            shareDialogErr = ApiClient.parseError(e)
                                        }
                                    }
                                }
                            )
                        }

                        HorizontalDivider()
                        Text("独立 / 一次性 / 章节邀请链接 (${s.links.size})", fontSize = 12.sp, fontWeight = FontWeight.Bold)
                        OutlinedTextField(
                            value = newLinkLabel,
                            onValueChange = { newLinkLabel = it },
                            label = { Text("备注标签（可选，如：助教、第1章试学）", fontSize = 11.sp) },
                            singleLine = true,
                            modifier = Modifier.fillMaxWidth()
                        )
                        Row(
                            modifier = Modifier.fillMaxWidth(),
                            horizontalArrangement = Arrangement.spacedBy(6.dp),
                            verticalAlignment = Alignment.CenterVertically
                        ) {
                            FilterChip(
                                selected = newLinkRole == "viewer",
                                onClick = { newLinkRole = "viewer" },
                                label = { Text("只读", fontSize = 11.sp) }
                            )
                            FilterChip(
                                selected = newLinkRole == "editor",
                                onClick = { newLinkRole = "editor" },
                                label = { Text("协作编辑", fontSize = 11.sp) }
                            )
                            Row(verticalAlignment = Alignment.CenterVertically) {
                                Checkbox(
                                    checked = newLinkOneTime,
                                    onCheckedChange = { newLinkOneTime = it }
                                )
                                Text("一次性(1人)", fontSize = 11.sp)
                            }
                        }
                        if (bankChapters.isNotEmpty()) {
                            Text("限定章节（不选默认整库）：", fontSize = 11.sp, color = palette.textSecondary)
                            Row(
                                modifier = Modifier.horizontalScroll(rememberScrollState()),
                                horizontalArrangement = Arrangement.spacedBy(6.dp)
                            ) {
                                bankChapters.forEach { ch ->
                                    val selected = newLinkChapterIds.contains(ch.id)
                                    FilterChip(
                                        selected = selected,
                                        onClick = {
                                            newLinkChapterIds = if (selected) {
                                                newLinkChapterIds - ch.id
                                            } else {
                                                newLinkChapterIds + ch.id
                                            }
                                        },
                                        label = { Text(ch.title, fontSize = 11.sp, maxLines = 1) }
                                    )
                                }
                            }
                        }
                        KsbPrimaryButton(
                            text = "生成独立邀请链接",
                            modifier = Modifier.fillMaxWidth(),
                            onClick = {
                                scope.launch {
                                    try {
                                        val res = viewModel.api().createBankShareLink(
                                            bankId,
                                            CreateBankShareLinkRequest(
                                                label = newLinkLabel.trim(),
                                                role = newLinkRole,
                                                maxUses = if (newLinkOneTime) 1 else null,
                                                chapterIds = newLinkChapterIds
                                            )
                                        )
                                        res.settings?.let { shareSettings = it }
                                        newLinkLabel = ""
                                        newLinkOneTime = false
                                        newLinkChapterIds = emptyList()
                                        shareDialogMsg = "已创建独立链接 ${res.link?.code ?: ""}"
                                    } catch (e: Exception) {
                                        shareDialogErr = ApiClient.parseError(e)
                                    }
                                }
                            }
                        )
                        s.links.forEach { link ->
                            Row(
                                modifier = Modifier.fillMaxWidth(),
                                horizontalArrangement = Arrangement.SpaceBetween,
                                verticalAlignment = Alignment.CenterVertically
                            ) {
                                Column(modifier = Modifier.weight(1f)) {
                                    Text(
                                        text = "${link.code} · ${link.label.ifBlank { if (link.role == "editor") "协作链接" else "学习链接" }}",
                                        fontSize = 12.sp,
                                        fontWeight = FontWeight.SemiBold,
                                        color = palette.textPrimary
                                    )
                                    Text(
                                        text = buildString {
                                            append(if (link.role == "editor") "协作" else "只读")
                                            append(" · 已用 ${link.usedCount}")
                                            if (link.maxUses != null) append("/${link.maxUses}")
                                            if (link.chapterNames.isNotEmpty()) append(" · 限${link.chapterNames.size}章")
                                            if (!link.isActive) append(" · 已停用")
                                            else if (link.isExpired) append(" · 已过期")
                                            else if (link.isFull) append(" · 已用完")
                                        },
                                        fontSize = 10.sp,
                                        color = palette.textMuted
                                    )
                                }
                                Row {
                                    TextButton(onClick = {
                                        clipboard.setText(AnnotatedString("${com.prismq.app.data.local.AppPreferences.FIXED_SERVER_URL}/s/${link.code}"))
                                        shareDialogMsg = "已复制短链：${link.code}"
                                    }) {
                                        Text("复制", fontSize = 11.sp)
                                    }
                                    IconButton(
                                        onClick = { openQrPoster(link.code) },
                                        modifier = Modifier.size(26.dp)
                                    ) {
                                        Icon(Icons.Default.QrCode2, contentDescription = "二维码", tint = palette.brand, modifier = Modifier.size(16.dp))
                                    }
                                    IconButton(
                                        onClick = {
                                            scope.launch {
                                                try {
                                                    val res = viewModel.api().deleteBankShareLink(bankId, link.id)
                                                    res.settings?.let { shareSettings = it }
                                                } catch (e: Exception) {
                                                    shareDialogErr = ApiClient.parseError(e)
                                                }
                                            }
                                        },
                                        modifier = Modifier.size(26.dp)
                                    ) {
                                        Icon(Icons.Default.DeleteOutline, contentDescription = "删除", tint = palette.error, modifier = Modifier.size(16.dp))
                                    }
                                }
                            }
                        }

                        HorizontalDivider()
                        Text("成员与协作角色 (${s.members.size})", fontSize = 12.sp, fontWeight = FontWeight.Bold)
                        Row(horizontalArrangement = Arrangement.spacedBy(6.dp), verticalAlignment = Alignment.CenterVertically) {
                            OutlinedTextField(
                                value = inviteAccountInput,
                                onValueChange = { inviteAccountInput = it },
                                label = { Text("对方用户名或邮箱", fontSize = 11.sp) },
                                singleLine = true,
                                modifier = Modifier.weight(1f)
                            )
                            FilterChip(
                                selected = inviteRoleInput == "editor",
                                onClick = { inviteRoleInput = if (inviteRoleInput == "editor") "viewer" else "editor" },
                                label = { Text(if (inviteRoleInput == "editor") "协作" else "只读", fontSize = 11.sp) }
                            )
                            KsbPrimaryButton(
                                text = "授权",
                                enabled = inviteAccountInput.trim().isNotEmpty(),
                                onClick = {
                                    scope.launch {
                                        try {
                                            val res = viewModel.api().addBankShareMember(
                                                bankId,
                                                AddBankShareMemberRequest(
                                                    account = inviteAccountInput.trim(),
                                                    role = inviteRoleInput
                                                )
                                            )
                                            shareSettings = s.copy(members = res.members)
                                            inviteAccountInput = ""
                                            shareDialogMsg = "已授权访问权限"
                                        } catch (e: Exception) {
                                            shareDialogErr = ApiClient.parseError(e)
                                        }
                                    }
                                }
                            )
                        }
                        s.members.forEach { m ->
                            Row(
                                modifier = Modifier.fillMaxWidth(),
                                horizontalArrangement = Arrangement.SpaceBetween,
                                verticalAlignment = Alignment.CenterVertically
                            ) {
                                Column(modifier = Modifier.weight(1f)) {
                                    Text("${m.nickname.ifBlank { m.username }} (@${m.username})", fontSize = 12.sp)
                                    if (m.allowedChapterIds.isNotEmpty()) {
                                        Text("限 ${m.allowedChapterIds.size} 个章节", fontSize = 10.sp, color = palette.warning)
                                    }
                                }
                                Row(verticalAlignment = Alignment.CenterVertically) {
                                    TextButton(onClick = {
                                        val nextRole = if (m.role == "editor") "viewer" else "editor"
                                        scope.launch {
                                            try {
                                                val res = viewModel.api().updateBankShareMember(
                                                    bankId,
                                                    m.userId,
                                                    UpdateBankShareMemberRequest(role = nextRole)
                                                )
                                                shareSettings = s.copy(members = res.members)
                                                shareDialogMsg = "已切换 ${m.username} 为${if (nextRole == "editor") "协作编辑" else "只读"}"
                                            } catch (e: Exception) {
                                                shareDialogErr = ApiClient.parseError(e)
                                            }
                                        }
                                    }) {
                                        Text(
                                            text = if (m.role == "editor") "协作编辑" else "只读",
                                            fontSize = 11.sp,
                                            color = if (m.role == "editor") palette.ai else palette.textSecondary
                                        )
                                    }
                                    IconButton(
                                        onClick = {
                                            scope.launch {
                                                try {
                                                    val res = viewModel.api().removeBankShareMember(bankId, m.userId)
                                                    shareSettings = s.copy(members = res.members)
                                                } catch (e: Exception) {
                                                    shareDialogErr = ApiClient.parseError(e)
                                                }
                                            }
                                        },
                                        modifier = Modifier.size(26.dp)
                                    ) {
                                        Icon(Icons.Default.DeleteOutline, contentDescription = "移除", tint = palette.error, modifier = Modifier.size(16.dp))
                                    }
                                }
                            }
                        }
                    }
                }
            },
            confirmButton = {
                TextButton(onClick = { showShareDialog = false }) { Text("关闭") }
            }
        )
    }

    BuiltInShareDialog(
        visible = showQrModal,
        dialogTitle = "题库内置分享 · 微信 / 小程序 / 系统分享",
        kindLabel = "题库",
        extraMeta = if ((qrInfo?.questionCount ?: 0) > 0) "${qrInfo?.questionCount}题" else "",
        loading = qrLoading,
        info = qrInfo,
        posterBitmap = qrBitmap,
        saveFilePrefix = "PrismQ_Bank",
        onDismiss = { showQrModal = false },
        onFeedback = { statusMsg = it }
    )

    if (showSelfTestDialog) {
        detail?.let { d ->
            SelfTestBuilderDialog(
                viewModel = viewModel,
                banks = emptyList(),
                fixedBankId = d.bank.id,
                fixedBankTitle = d.bank.title,
                fixedChapters = d.chapters,
                fixedQuestions = d.questions,
                fixedStats = d.stats,
                onDismiss = { showSelfTestDialog = false },
                onCreated = onExamCreated
            )
        }
    }
}

@Composable
private fun PracticeModeCard(
    icon: ImageVector,
    title: String,
    subtitle: String,
    accent: Color,
    isPrimary: Boolean = false,
    modifier: Modifier = Modifier,
    onClick: () -> Unit
) {
    val palette = KsbTheme.colors
    Surface(
        modifier = modifier.clickable(onClick = onClick),
        shape = RoundedCornerShape(12.dp),
        color = if (isPrimary) palette.brand else palette.card,
        border = BorderStroke(1.dp, if (isPrimary) palette.brand else palette.border),
        shadowElevation = if (palette.isDark) 0.dp else 1.dp
    ) {
        Column(modifier = Modifier.padding(12.dp)) {
            Box(
                modifier = Modifier
                    .size(32.dp)
                    .background(
                        if (isPrimary) Color.White.copy(alpha = 0.22f) else accent.copy(alpha = 0.14f),
                        RoundedCornerShape(8.dp)
                    ),
                contentAlignment = Alignment.Center
            ) {
                Icon(
                    imageVector = icon,
                    contentDescription = null,
                    tint = if (isPrimary) Color.White else accent,
                    modifier = Modifier.size(18.dp)
                )
            }
            Spacer(modifier = Modifier.height(8.dp))
            Text(
                text = title,
                fontSize = 13.sp,
                fontWeight = FontWeight.Bold,
                color = if (isPrimary) Color.White else palette.textPrimary,
                maxLines = 1
            )
            Text(
                text = subtitle,
                fontSize = 10.sp,
                color = if (isPrimary) Color.White.copy(alpha = 0.85f) else palette.textMuted,
                maxLines = 1
            )
        }
    }
}
