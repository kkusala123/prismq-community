package com.prismq.app.ui.screens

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
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.FilterChip
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Snackbar
import androidx.compose.material3.SnackbarDuration
import androidx.compose.material3.SnackbarHost
import androidx.compose.material3.SnackbarHostState
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.material3.TopAppBar
import androidx.compose.material3.TopAppBarDefaults
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalClipboardManager
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.prismq.app.BuildConfig
import com.prismq.app.data.model.AiTestRequest
import com.prismq.app.data.model.ChangePasswordRequest
import com.prismq.app.data.model.PersonalAiConfigDto
import com.prismq.app.data.model.UpdateAdminAiConfigRequest
import com.prismq.app.data.model.UpdateSettingsRequest
import com.prismq.app.data.model.sanitizeDisplayName
import com.prismq.app.data.remote.ApiClient
import com.prismq.app.ui.MainViewModel
import com.prismq.app.ui.components.KsbBadge
import com.prismq.app.ui.components.KsbCard
import com.prismq.app.ui.components.KsbOutlineButton
import com.prismq.app.ui.components.KsbPrimaryButton
import com.prismq.app.ui.components.KsbPullRefreshBox
import com.prismq.app.ui.theme.KsbTheme
import kotlinx.coroutines.launch

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun SettingsScreen(
    viewModel: MainViewModel,
    onBack: () -> Unit,
    onOpenAdmin: () -> Unit
) {
    val palette = KsbTheme.colors
    val scope = rememberCoroutineScope()
    val user = viewModel.currentUser
    val isAdmin = user?.role == "admin"

    var nickname by remember(user?.id) {
        mutableStateOf(sanitizeDisplayName(user?.nickname, user?.username ?: ""))
    }
    var removeCountText by remember(user?.id) {
        mutableStateOf((user?.settings?.removeAfterCorrectCount ?: 3).toString())
    }
    var autoNext by remember(user?.id) {
        mutableStateOf(user?.settings?.autoNextOnCorrect ?: true)
    }
    var autoNextDelayMs by remember(user?.id) {
        mutableIntStateOf(user?.settings?.autoNextDelayMs ?: viewModel.autoNextDelayMs)
    }
    var switchAnimationMs by remember(user?.id) {
        mutableIntStateOf(user?.settings?.switchAnimationMs ?: viewModel.switchAnimationMs)
    }

    var personalBaseUrl by remember(user?.id) {
        mutableStateOf(user?.settings?.aiConfig?.baseUrl ?: "https://api.deepseek.com/v1")
    }
    var personalModel by remember(user?.id) {
        mutableStateOf(user?.settings?.aiConfig?.model ?: "deepseek-chat")
    }
    var personalKey by remember(user?.id) {
        mutableStateOf(user?.settings?.aiConfig?.apiKey ?: "")
    }

    var sysBaseUrl by remember { mutableStateOf("https://api.deepseek.com/v1") }
    var sysModel by remember { mutableStateOf("deepseek-chat") }
    var sysKey by remember { mutableStateOf("") }
    var sysHasKey by remember { mutableStateOf(false) }
    var allowMemberSysKey by remember { mutableStateOf(true) }

    var oldPwd by remember { mutableStateOf("") }
    var newPwd by remember { mutableStateOf("") }

    var expandPersonalAi by remember { mutableStateOf(false) }
    var expandSystemAi by remember { mutableStateOf(false) }
    var expandPassword by remember { mutableStateOf(false) }
    var expandMultiPlatform by remember { mutableStateOf(false) }

    val snackbarHostState = remember { SnackbarHostState() }
    var snackbarIsError by remember { mutableStateOf(false) }
    var updateCheckHint by remember { mutableStateOf<String?>(null) }
    var updateCheckIsError by remember { mutableStateOf(false) }
    var saving by remember { mutableStateOf(false) }
    var isRefreshing by remember { mutableStateOf(false) }

    fun showFeedback(text: String, isError: Boolean = false) {
        snackbarIsError = isError
        scope.launch {
            snackbarHostState.currentSnackbarData?.dismiss()
            snackbarHostState.showSnackbar(
                message = text,
                duration = if (isError) SnackbarDuration.Long else SnackbarDuration.Short
            )
        }
    }

    fun refreshSettingsPage(fromPull: Boolean = false) {
        scope.launch {
            if (fromPull) isRefreshing = true
            try {
                if (fromPull) {
                    viewModel.refreshUser()
                    viewModel.checkAppUpdate(manual = false) {}
                }
                if (isAdmin) {
                    val res = viewModel.api().getAdminAiConfig().aiConfig
                    sysBaseUrl = res.baseUrl.ifBlank { "https://api.deepseek.com/v1" }
                    sysModel = res.model.ifBlank { "deepseek-chat" }
                    sysKey = res.apiKey
                    sysHasKey = res.hasApiKey
                    allowMemberSysKey = res.allowMemberUseSystemKey
                }
            } catch (e: Exception) {
                if (fromPull) showFeedback(ApiClient.parseError(e), isError = true)
            } finally {
                isRefreshing = false
            }
        }
    }

    LaunchedEffect(isAdmin) {
        refreshSettingsPage(fromPull = false)
    }

    Scaffold(
        containerColor = palette.canvas,
        snackbarHost = {
            SnackbarHost(hostState = snackbarHostState) { data ->
                Snackbar(
                    snackbarData = data,
                    containerColor = if (snackbarIsError) palette.error else palette.textPrimary,
                    contentColor = if (snackbarIsError) Color.White else palette.card
                )
            }
        },
        topBar = {
            TopAppBar(
                colors = TopAppBarDefaults.topAppBarColors(containerColor = palette.card),
                title = { Text("系统设置", fontSize = 16.sp, fontWeight = FontWeight.Bold, color = palette.textPrimary) },
                navigationIcon = {
                    IconButton(onClick = onBack) {
                        Icon(Icons.AutoMirrored.Filled.ArrowBack, contentDescription = "返回", tint = palette.textPrimary)
                    }
                }
            )
        }
    ) { innerPad ->
        KsbPullRefreshBox(
            isRefreshing = isRefreshing,
            onRefresh = { refreshSettingsPage(fromPull = true) },
            modifier = Modifier
                .fillMaxSize()
                .padding(innerPad)
        ) {
            LazyColumn(
                modifier = Modifier.fillMaxSize(),
                contentPadding = PaddingValues(14.dp),
                verticalArrangement = Arrangement.spacedBy(12.dp)
            ) {
            // 1. 官方公网服务连接状态（已锁定，禁止切换）
            item(key = "server") {
                KsbCard {
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.SpaceBetween,
                        verticalAlignment = Alignment.CenterVertically
                    ) {
                        Text("服务端连接", fontSize = 15.sp, fontWeight = FontWeight.Bold, color = palette.textPrimary)
                        KsbBadge(text = "已锁定官方服务")
                    }
                    Spacer(modifier = Modifier.height(6.dp))
                    Text(viewModel.serverUrl, fontSize = 13.sp, fontWeight = FontWeight.Medium, color = palette.brand)
                    Spacer(modifier = Modifier.height(4.dp))
                    Text("客户端已严格锁定官方服务器，禁止切换其他地址", fontSize = 11.sp, color = palette.textSecondary)
                }
            }

            // 2. 主题外观与切题节奏
            item(key = "theme") {
                KsbCard {
                    Text("主题与刷题动画", fontSize = 15.sp, fontWeight = FontWeight.Bold, color = palette.textPrimary)
                    Spacer(modifier = Modifier.height(8.dp))
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.SpaceBetween,
                        verticalAlignment = Alignment.CenterVertically
                    ) {
                        Text("黑夜模式（Obsidian）", fontSize = 13.sp, color = palette.textPrimary)
                        Switch(checked = viewModel.darkMode, onCheckedChange = { viewModel.setDarkModeEnabled(it) })
                    }
                    if (viewModel.currentUser?.role == "admin") {
                        Row(
                            modifier = Modifier.fillMaxWidth(),
                            horizontalArrangement = Arrangement.SpaceBetween,
                            verticalAlignment = Alignment.CenterVertically
                        ) {
                            Column(modifier = Modifier.weight(1f)) {
                                Text("PTA 风味主题（管理员测试版）", fontSize = 13.sp, color = palette.textPrimary)
                                Text("学术评测蓝配色，仅管理员可见试用", fontSize = 11.sp, color = palette.textMuted)
                            }
                            Switch(
                                checked = viewModel.effectivePtaTheme,
                                onCheckedChange = { viewModel.setPtaThemeEnabled(it) }
                            )
                        }
                    }
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.SpaceBetween,
                        verticalAlignment = Alignment.CenterVertically
                    ) {
                        Text("刷题护眼底色", fontSize = 13.sp, color = palette.textPrimary)
                        Switch(checked = viewModel.eyeCare, onCheckedChange = { viewModel.updatePracticeAppearance(viewModel.fontSize, it) })
                    }
                    Spacer(modifier = Modifier.height(6.dp))
                    Text("切题动画时长", fontSize = 12.sp, color = palette.textSecondary)
                    Row(
                        modifier = Modifier.horizontalScroll(rememberScrollState()),
                        horizontalArrangement = Arrangement.spacedBy(6.dp)
                    ) {
                        listOf(0 to "无动画", 180 to "轻快", 260 to "丝滑(默认)", 420 to "柔和").forEach { (ms, label) ->
                            FilterChip(
                                selected = switchAnimationMs == ms,
                                onClick = {
                                    switchAnimationMs = ms
                                    viewModel.updatePracticeTiming(autoNextDelayMs, ms)
                                },
                                label = { Text(label, fontSize = 11.sp) }
                            )
                        }
                    }
                    Spacer(modifier = Modifier.height(4.dp))
                    Text("答对自动跳下一题延迟", fontSize = 12.sp, color = palette.textSecondary)
                    Row(
                        modifier = Modifier.horizontalScroll(rememberScrollState()),
                        horizontalArrangement = Arrangement.spacedBy(6.dp)
                    ) {
                        listOf(250 to "0.25s", 450 to "0.45s", 650 to "0.65s(默认)", 1200 to "1.2s").forEach { (ms, label) ->
                            FilterChip(
                                selected = autoNextDelayMs == ms,
                                onClick = {
                                    autoNextDelayMs = ms
                                    viewModel.updatePracticeTiming(ms, switchAnimationMs)
                                },
                                label = { Text(label, fontSize = 11.sp) }
                            )
                        }
                    }
                }
            }

            // 3. 个人资料与刷题规则
            item(key = "profile") {
                KsbCard {
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.SpaceBetween,
                        verticalAlignment = Alignment.CenterVertically
                    ) {
                        Text("个人资料与练习规则", fontSize = 15.sp, fontWeight = FontWeight.Bold, color = palette.textPrimary)
                        KsbBadge(text = if (isAdmin) "系统管理员" else "普通成员")
                    }
                    Spacer(modifier = Modifier.height(10.dp))
                    OutlinedTextField(
                        value = nickname,
                        onValueChange = { nickname = it },
                        label = { Text("显示昵称") },
                        singleLine = true,
                        modifier = Modifier.fillMaxWidth()
                    )
                    Spacer(modifier = Modifier.height(8.dp))
                    OutlinedTextField(
                        value = removeCountText,
                        onValueChange = { removeCountText = it.filter { c -> c.isDigit() } },
                        label = { Text("错题连对移出阈值（默认 3）") },
                        singleLine = true,
                        modifier = Modifier.fillMaxWidth()
                    )
                    Spacer(modifier = Modifier.height(8.dp))
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.SpaceBetween
                    ) {
                        Text("单选/判断答对后自动跳下一题", fontSize = 13.sp, color = palette.textPrimary)
                        Switch(checked = autoNext, onCheckedChange = { autoNext = it })
                    }
                    Spacer(modifier = Modifier.height(10.dp))
                    KsbPrimaryButton(
                        text = "保存全部偏好至云端",
                        loading = saving,
                        modifier = Modifier.fillMaxWidth(),
                        onClick = {
                            saving = true
                            scope.launch {
                                try {
                                    val res = viewModel.api().updateSettings(
                                        UpdateSettingsRequest(
                                            nickname = nickname.trim(),
                                            removeAfterCorrectCount = removeCountText.toIntOrNull()?.coerceIn(1, 20) ?: 3,
                                            autoNextOnCorrect = autoNext,
                                            autoNextDelayMs = autoNextDelayMs,
                                            switchAnimationMs = switchAnimationMs
                                        )
                                    )
                                    viewModel.replaceUser(res.user)
                                    showFeedback("个人与节奏设置已同步云端")
                                } catch (e: Exception) {
                                    showFeedback(ApiClient.parseError(e), isError = true)
                                } finally {
                                    saving = false
                                }
                            }
                        }
                    )
                }
            }

            if (isAdmin) {
                item(key = "admin_entry") {
                    KsbCard(borderColor = palette.brandBorder) {
                        Text("管理员专属系统管理台", fontSize = 15.sp, fontWeight = FontWeight.Bold, color = palette.brand)
                        Spacer(modifier = Modifier.height(4.dp))
                        Text("进入查看全站用户治理、真实使用时长统计、全站公私有题库及审计日志。", fontSize = 12.sp, color = palette.textSecondary)
                        Spacer(modifier = Modifier.height(10.dp))
                        KsbPrimaryButton(
                            text = "打开系统管理控制台",
                            modifier = Modifier.fillMaxWidth(),
                            onClick = onOpenAdmin
                        )
                    }
                }
            }

            // 4. 个人 AI 接口配置（默认折叠精简显示）
            item(key = "personal_ai") {
                val personalConfigured = user?.hasPersonalAiKey == true || personalKey.isNotBlank()
                KsbCard {
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .clickable { expandPersonalAi = !expandPersonalAi },
                        horizontalArrangement = Arrangement.SpaceBetween,
                        verticalAlignment = Alignment.CenterVertically
                    ) {
                        Column(modifier = Modifier.weight(1f)) {
                            Text("个人自定义 AI 接口（可选）", fontSize = 15.sp, fontWeight = FontWeight.Bold, color = palette.textPrimary)
                            Text("覆盖全局模型与个人 API Key", fontSize = 11.sp, color = palette.textSecondary)
                        }
                        Row(
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(6.dp)
                        ) {
                            KsbBadge(text = if (personalConfigured) "已配置" else "未配置")
                            Text(
                                text = if (expandPersonalAi) "收起 ▲" else "展开 ▼",
                                fontSize = 11.sp,
                                color = palette.brand,
                                fontWeight = FontWeight.SemiBold
                            )
                        }
                    }
                    if (expandPersonalAi) {
                        Spacer(modifier = Modifier.height(10.dp))
                        OutlinedTextField(
                            value = personalBaseUrl,
                            onValueChange = { personalBaseUrl = it },
                            label = { Text("Base URL") },
                            singleLine = true,
                            modifier = Modifier.fillMaxWidth()
                        )
                        Spacer(modifier = Modifier.height(8.dp))
                        OutlinedTextField(
                            value = personalModel,
                            onValueChange = { personalModel = it },
                            label = { Text("模型名称") },
                            singleLine = true,
                            modifier = Modifier.fillMaxWidth()
                        )
                        Spacer(modifier = Modifier.height(8.dp))
                        OutlinedTextField(
                            value = personalKey,
                            onValueChange = { personalKey = it },
                            label = { Text("个人 API Key") },
                            visualTransformation = PasswordVisualTransformation(),
                            singleLine = true,
                            modifier = Modifier.fillMaxWidth()
                        )
                        Spacer(modifier = Modifier.height(10.dp))
                        Row(horizontalArrangement = Arrangement.spacedBy(8.dp), modifier = Modifier.fillMaxWidth()) {
                            KsbOutlineButton(
                                text = "测试连接",
                                modifier = Modifier.weight(1f),
                                onClick = {
                                    scope.launch {
                                        try {
                                            val res = viewModel.api().testAiConnection(
                                                AiTestRequest(
                                                    scope = "personal",
                                                    baseUrl = personalBaseUrl.trim(),
                                                    apiKey = personalKey.trim(),
                                                    model = personalModel.trim()
                                                )
                                            )
                                            if (res.ok) showFeedback("个人 AI 连通成功 (${res.latencyMs}ms)")
                                            else showFeedback(res.error.ifBlank { "测试失败" }, isError = true)
                                        } catch (e: Exception) {
                                            showFeedback(ApiClient.parseError(e), isError = true)
                                        }
                                    }
                                }
                            )
                            KsbPrimaryButton(
                                text = "保存个人 AI",
                                modifier = Modifier.weight(1f),
                                onClick = {
                                    scope.launch {
                                        try {
                                            val res = viewModel.api().updateSettings(
                                                UpdateSettingsRequest(
                                                    aiConfig = PersonalAiConfigDto(
                                                        baseUrl = personalBaseUrl.trim(),
                                                        apiKey = personalKey.trim(),
                                                        model = personalModel.trim()
                                                    )
                                                )
                                            )
                                            viewModel.replaceUser(res.user)
                                            showFeedback("个人 AI 配置已保存")
                                        } catch (e: Exception) {
                                            showFeedback(ApiClient.parseError(e), isError = true)
                                        }
                                    }
                                }
                            )
                        }
                    }
                }
            }

            if (isAdmin) {
                item(key = "system_ai") {
                    KsbCard(borderColor = palette.brandBorder) {
                        Row(
                            modifier = Modifier
                                .fillMaxWidth()
                                .clickable { expandSystemAi = !expandSystemAi },
                            horizontalArrangement = Arrangement.SpaceBetween,
                            verticalAlignment = Alignment.CenterVertically
                        ) {
                            Text("全局共享 AI 配置 (Admin)", fontSize = 15.sp, fontWeight = FontWeight.Bold, color = palette.brand)
                            Row(
                                verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.spacedBy(6.dp)
                            ) {
                                KsbBadge(text = if (sysHasKey) "已配置" else "未配置")
                                Text(
                                    text = if (expandSystemAi) "收起 ▲" else "展开 ▼",
                                    fontSize = 11.sp,
                                    color = palette.brand,
                                    fontWeight = FontWeight.SemiBold
                                )
                            }
                        }
                        if (expandSystemAi) {
                            Spacer(modifier = Modifier.height(10.dp))
                            OutlinedTextField(
                                value = sysBaseUrl,
                                onValueChange = { sysBaseUrl = it },
                                label = { Text("全局 Base URL") },
                                singleLine = true,
                                modifier = Modifier.fillMaxWidth()
                            )
                            Spacer(modifier = Modifier.height(8.dp))
                            OutlinedTextField(
                                value = sysModel,
                                onValueChange = { sysModel = it },
                                label = { Text("全局模型名称") },
                                singleLine = true,
                                modifier = Modifier.fillMaxWidth()
                            )
                            Spacer(modifier = Modifier.height(8.dp))
                            OutlinedTextField(
                                value = sysKey,
                                onValueChange = { sysKey = it },
                                label = { Text("全局 API Key（留空保持原密钥）") },
                                visualTransformation = PasswordVisualTransformation(),
                                singleLine = true,
                                modifier = Modifier.fillMaxWidth()
                            )
                            Spacer(modifier = Modifier.height(8.dp))
                            Row(
                                modifier = Modifier.fillMaxWidth(),
                                verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.SpaceBetween
                            ) {
                                Text("允许普通成员静默调用全局 AI", fontSize = 12.sp, color = palette.textPrimary, modifier = Modifier.weight(1f))
                                Switch(checked = allowMemberSysKey, onCheckedChange = { allowMemberSysKey = it })
                            }
                            Spacer(modifier = Modifier.height(10.dp))
                            Row(horizontalArrangement = Arrangement.spacedBy(8.dp), modifier = Modifier.fillMaxWidth()) {
                                KsbOutlineButton(
                                    text = "测试全局",
                                    modifier = Modifier.weight(1f),
                                    onClick = {
                                        scope.launch {
                                            try {
                                                val res = viewModel.api().testAiConnection(
                                                    AiTestRequest(
                                                        scope = "system",
                                                        baseUrl = sysBaseUrl.trim(),
                                                        apiKey = sysKey.trim(),
                                                        model = sysModel.trim()
                                                    )
                                                )
                                                if (res.ok) showFeedback("全局 AI 测试成功 (${res.latencyMs}ms)")
                                                else showFeedback(res.error.ifBlank { "测试失败" }, isError = true)
                                            } catch (e: Exception) {
                                                showFeedback(ApiClient.parseError(e), isError = true)
                                            }
                                        }
                                    }
                                )
                                KsbPrimaryButton(
                                    text = "保存全局",
                                    modifier = Modifier.weight(1f),
                                    onClick = {
                                        scope.launch {
                                            try {
                                                val res = viewModel.api().updateAdminAiConfig(
                                                    UpdateAdminAiConfigRequest(
                                                        baseUrl = sysBaseUrl.trim(),
                                                        model = sysModel.trim(),
                                                        apiKey = sysKey.trim(),
                                                        allowMemberUseSystemKey = allowMemberSysKey
                                                    )
                                                ).aiConfig
                                                sysKey = res.apiKey
                                                sysHasKey = res.hasApiKey
                                                viewModel.refreshUser()
                                                showFeedback("全局 AI 配置已更新")
                                            } catch (e: Exception) {
                                                showFeedback(ApiClient.parseError(e), isError = true)
                                            }
                                        }
                                    }
                                )
                            }
                        }
                    }
                }
            }

            // 5. 修改密码（默认折叠）
            item(key = "password") {
                KsbCard {
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .clickable { expandPassword = !expandPassword },
                        horizontalArrangement = Arrangement.SpaceBetween,
                        verticalAlignment = Alignment.CenterVertically
                    ) {
                        Text("账户安全 · 修改登录密码", fontSize = 15.sp, fontWeight = FontWeight.Bold, color = palette.textPrimary)
                        Row(
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(6.dp)
                        ) {
                            KsbBadge(text = "安全")
                            Text(
                                text = if (expandPassword) "收起 ▲" else "展开 ▼",
                                fontSize = 11.sp,
                                color = palette.brand,
                                fontWeight = FontWeight.SemiBold
                            )
                        }
                    }
                    if (expandPassword) {
                        Spacer(modifier = Modifier.height(8.dp))
                        OutlinedTextField(
                            value = oldPwd,
                            onValueChange = { oldPwd = it },
                            label = { Text("原密码") },
                            visualTransformation = PasswordVisualTransformation(),
                            singleLine = true,
                            modifier = Modifier.fillMaxWidth()
                        )
                        Spacer(modifier = Modifier.height(8.dp))
                        OutlinedTextField(
                            value = newPwd,
                            onValueChange = { newPwd = it },
                            label = { Text("新密码（至少 6 位）") },
                            visualTransformation = PasswordVisualTransformation(),
                            singleLine = true,
                            modifier = Modifier.fillMaxWidth()
                        )
                        Spacer(modifier = Modifier.height(10.dp))
                        KsbOutlineButton(
                            text = "更新密码",
                            enabled = oldPwd.isNotBlank() && newPwd.length >= 6,
                            modifier = Modifier.fillMaxWidth(),
                            onClick = {
                                scope.launch {
                                    try {
                                        viewModel.api().changePassword(ChangePasswordRequest(oldPwd, newPwd))
                                        oldPwd = ""
                                        newPwd = ""
                                        showFeedback("密码修改成功")
                                    } catch (e: Exception) {
                                        showFeedback(ApiClient.parseError(e), isError = true)
                                    }
                                }
                            }
                        )
                    }
                }
            }

            // 6. 多端功能差异说明（默认折叠）
            item(key = "multi_platform") {
                val clipboard = LocalClipboardManager.current
                val webUrl = com.prismq.app.data.local.AppPreferences.FIXED_SERVER_URL
                KsbCard {
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .clickable { expandMultiPlatform = !expandMultiPlatform },
                        horizontalArrangement = Arrangement.SpaceBetween,
                        verticalAlignment = Alignment.CenterVertically
                    ) {
                        Text("Web 扩展能力说明", fontSize = 15.sp, fontWeight = FontWeight.Bold, color = palette.textPrimary)
                        Row(
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(6.dp)
                        ) {
                            KsbBadge(text = "OJ / 导出")
                            Text(
                                text = if (expandMultiPlatform) "收起 ▲" else "展开 ▼",
                                fontSize = 11.sp,
                                color = palette.brand,
                                fontWeight = FontWeight.SemiBold
                            )
                        }
                    }
                    if (expandMultiPlatform) {
                        Spacer(modifier = Modifier.height(6.dp))
                        Text(
                            text = "Web 网页端额外提供在线 PTA/HUSTOJ 代码评测、剪贴板导题、题库导出 Excel/Word 及纸质打印功能：",
                            fontSize = 12.sp,
                            color = palette.textSecondary
                        )
                        Spacer(modifier = Modifier.height(8.dp))
                        KsbOutlineButton(
                            text = "复制网页端地址 ($webUrl)",
                            modifier = Modifier.fillMaxWidth(),
                            onClick = {
                                clipboard.setText(AnnotatedString(webUrl))
                                showFeedback("已复制网页端地址，可在电脑或手机浏览器打开")
                            }
                        )
                    }
                }
            }

            // 7. 应用更新与版本检测
            item(key = "app_update") {
                KsbCard {
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.SpaceBetween,
                        verticalAlignment = Alignment.CenterVertically
                    ) {
                        Column(modifier = Modifier.weight(1f)) {
                            Text("应用版本", fontSize = 15.sp, fontWeight = FontWeight.Bold, color = palette.textPrimary)
                            Spacer(modifier = Modifier.height(2.dp))
                            Text(
                                text = "当前版本 v${BuildConfig.VERSION_NAME} (${BuildConfig.VERSION_CODE})",
                                fontSize = 12.sp,
                                color = palette.textSecondary
                            )
                            val latest = viewModel.availableUpdate
                            if (latest != null) {
                                Text(
                                    text = "发现新版本 v${com.prismq.app.util.AppUpdateManager.normalizeVersion(latest.versionName)}",
                                    fontSize = 12.sp,
                                    color = palette.brand,
                                    fontWeight = FontWeight.Medium
                                )
                            }
                            if (!updateCheckHint.isNullOrBlank()) {
                                Spacer(modifier = Modifier.height(4.dp))
                                Text(
                                    text = updateCheckHint!!,
                                    fontSize = 12.sp,
                                    color = if (updateCheckIsError) palette.error else palette.brand,
                                    fontWeight = FontWeight.Medium
                                )
                            }
                        }
                        KsbOutlineButton(
                            text = if (viewModel.isCheckingUpdate) "检查中..." else "检查更新",
                            enabled = !viewModel.isCheckingUpdate,
                            onClick = {
                                updateCheckIsError = false
                                updateCheckHint = "正在检查最新版本..."
                                viewModel.checkAppUpdate(
                                    manual = true,
                                    onResult = { resultText ->
                                        updateCheckIsError = false
                                        updateCheckHint = resultText
                                        showFeedback(resultText)
                                    },
                                    onError = { errText ->
                                        updateCheckIsError = true
                                        updateCheckHint = errText
                                        showFeedback(errText, isError = true)
                                    }
                                )
                            }
                        )
                    }

                    if (viewModel.availableUpdate != null) {
                        Spacer(modifier = Modifier.height(10.dp))
                        KsbPrimaryButton(
                            text = "立即下载并安装新版本",
                            modifier = Modifier.fillMaxWidth(),
                            onClick = { viewModel.openAvailableUpdatePrompt() }
                        )
                    }

                    if (isAdmin) {
                        Spacer(modifier = Modifier.height(8.dp))
                        KsbOutlineButton(
                            text = "从 GitHub 拉取最新 APK 并推送更新",
                            modifier = Modifier.fillMaxWidth(),
                            onClick = {
                                scope.launch {
                                    viewModel.adminSyncAndPushUpdate()
                                        .onSuccess { showFeedback(it) }
                                        .onFailure { showFeedback(it.message ?: "同步推送失败", isError = true) }
                                }
                            }
                        )
                    }
                }
            }

            // 8. 资源包热更新（免重装 APK，防止频繁安装引起系统风控）
            item(key = "resource_pack_ota") {
                KsbCard {
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.SpaceBetween,
                        verticalAlignment = Alignment.CenterVertically
                    ) {
                        Column(modifier = Modifier.weight(1f)) {
                            Text("资源热更新包", fontSize = 15.sp, fontWeight = FontWeight.Bold, color = palette.textPrimary)
                            Spacer(modifier = Modifier.height(2.dp))
                            val activePackText = if (viewModel.activePackVersionCode > 0) {
                                "已生效 #${viewModel.activePackVersionCode} (v${viewModel.activePackVersionName.ifBlank { "1.0" }})"
                            } else {
                                "使用内置默认配置资源"
                            }
                            Text(
                                text = activePackText,
                                fontSize = 12.sp,
                                color = palette.textSecondary
                            )
                            Text(
                                text = "仅更新公告、考试预设等静态资源，无需重复安装 APK 避免风控",
                                fontSize = 11.sp,
                                color = palette.textMuted
                            )
                            val packAvailable = viewModel.availableResourcePack
                            if (packAvailable != null) {
                                Spacer(modifier = Modifier.height(3.dp))
                                Text(
                                    text = "发现新资源包 #${packAvailable.versionCode}（${packAvailable.releaseNotes}）",
                                    fontSize = 12.sp,
                                    color = palette.brand,
                                    fontWeight = FontWeight.Medium
                                )
                            }
                            viewModel.resourcePackStatusMessage?.let { msg ->
                                Spacer(modifier = Modifier.height(3.dp))
                                Text(
                                    text = msg,
                                    fontSize = 12.sp,
                                    color = if (msg.contains("失败") || msg.contains("未通过")) palette.error else palette.brand
                                )
                            }
                        }
                        KsbOutlineButton(
                            text = if (viewModel.isCheckingResourcePack) "检查中..." else "检查热更",
                            enabled = !viewModel.isCheckingResourcePack && !viewModel.isApplyingResourcePack,
                            onClick = {
                                viewModel.checkResourcePackUpdate(
                                    manual = true,
                                    onResult = { showFeedback(it) },
                                    onError = { showFeedback(it, isError = true) }
                                )
                            }
                        )
                    }

                    if (viewModel.availableResourcePack != null) {
                        Spacer(modifier = Modifier.height(10.dp))
                        KsbPrimaryButton(
                            text = if (viewModel.isApplyingResourcePack) {
                                "正在校验应用 (${(viewModel.resourcePackProgress * 100).toInt()}%)..."
                            } else {
                                "立即热更新资源包"
                            },
                            enabled = !viewModel.isApplyingResourcePack,
                            modifier = Modifier.fillMaxWidth(),
                            onClick = {
                                viewModel.applyAvailableResourcePack(
                                    silent = false,
                                    onResult = { showFeedback(it) },
                                    onError = { showFeedback(it, isError = true) }
                                )
                            }
                        )
                    }

                    if (viewModel.activePackVersionCode > 0) {
                        Spacer(modifier = Modifier.height(8.dp))
                        KsbOutlineButton(
                            text = "恢复内置默认资源",
                            modifier = Modifier.fillMaxWidth(),
                            onClick = {
                                viewModel.resetResourcePack { showFeedback(it) }
                            }
                        )
                    }

                    Spacer(modifier = Modifier.height(10.dp))
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.SpaceBetween,
                        verticalAlignment = Alignment.CenterVertically
                    ) {
                        Column(modifier = Modifier.weight(1f)) {
                            Text("Web 离线资源包视图（可选）", fontSize = 13.sp, fontWeight = FontWeight.SemiBold, color = palette.textPrimary)
                            Text("v2.7.0 默认使用原生 Jetpack Compose 界面；开启后可切换至热更 Web 视图", fontSize = 11.sp, color = palette.textMuted)
                        }
                        Switch(
                            checked = viewModel.hybridWebMode,
                            onCheckedChange = { enabled ->
                                viewModel.setHybridWebModeEnabled(enabled)
                            }
                        )
                    }
                }
            }

            item(key = "logout") {
                KsbPrimaryButton(
                    text = "退出当前账号",
                    containerColor = palette.error,
                    modifier = Modifier.fillMaxWidth(),
                    onClick = { viewModel.logout() }
                )
                Spacer(modifier = Modifier.height(24.dp))
            }
        }
        }
    }
}
