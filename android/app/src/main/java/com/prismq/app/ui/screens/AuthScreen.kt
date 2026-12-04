package com.prismq.app.ui.screens

import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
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
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.DarkMode
import androidx.compose.material.icons.filled.LightMode
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.OutlinedTextFieldDefaults
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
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
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.prismq.app.ui.MainViewModel
import com.prismq.app.ui.components.KsbBadge
import com.prismq.app.ui.components.KsbBanner
import com.prismq.app.ui.components.KsbCard
import com.prismq.app.ui.components.KsbOutlineButton
import com.prismq.app.ui.components.KsbPrimaryButton
import com.prismq.app.ui.components.KsbSegmentedControl
import com.prismq.app.ui.theme.KsbTheme
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

@Composable
fun AuthScreen(viewModel: MainViewModel) {
    val palette = KsbTheme.colors
    val scope = rememberCoroutineScope()
    var authMode by remember { mutableStateOf("login") } // login | register | reset
    var needsSetup by remember { mutableStateOf(false) }
    var allowRegistration by remember { mutableStateOf(true) }
    var emailEnabled by remember { mutableStateOf(false) }
    var requireEmailVerification by remember { mutableStateOf(false) }

    var account by remember { mutableStateOf("") }
    var username by remember { mutableStateOf("") }
    var email by remember { mutableStateOf("") }
    var emailCode by remember { mutableStateOf("") }
    var nickname by remember { mutableStateOf("") }
    var password by remember { mutableStateOf("") }

    var submitting by remember { mutableStateOf(false) }
    var sendingCode by remember { mutableStateOf(false) }
    var cooldownSec by remember { mutableIntStateOf(0) }
    var errorMsg by remember { mutableStateOf(viewModel.authBannerError) }
    var infoMsg by remember { mutableStateOf<String?>(null) }

    LaunchedEffect(Unit) {
        try {
            val status = viewModel.api().bootstrapStatus()
            needsSetup = status.needsSetup
            allowRegistration = status.allowRegistration
            emailEnabled = status.emailEnabled
            requireEmailVerification = status.requireEmailVerificationOnRegister
            if (status.needsSetup) {
                authMode = "register"
            } else if (!status.allowRegistration) {
                authMode = "login"
            }
        } catch (_: Exception) {
        }
    }

    LaunchedEffect(cooldownSec) {
        if (cooldownSec > 0) {
            delay(1000)
            cooldownSec -= 1
        }
    }

    Box(
        modifier = Modifier
            .fillMaxSize()
            .background(palette.canvas)
            .statusBarsPadding()
    ) {
        IconButton(
            onClick = { viewModel.toggleDarkMode() },
            modifier = Modifier
                .align(Alignment.TopEnd)
                .padding(8.dp)
        ) {
            Icon(
                imageVector = if (viewModel.darkMode) Icons.Default.LightMode else Icons.Default.DarkMode,
                contentDescription = if (viewModel.darkMode) "浅色模式" else "黑夜模式",
                tint = if (viewModel.darkMode) palette.warning else palette.textSecondary
            )
        }

        Column(
            modifier = Modifier
                .fillMaxSize()
                .verticalScroll(rememberScrollState())
                .padding(horizontal = 24.dp, vertical = 32.dp),
            horizontalAlignment = Alignment.CenterHorizontally
        ) {
            Spacer(modifier = Modifier.height(14.dp))
            Canvas(
                modifier = Modifier
                    .size(64.dp)
                    .clip(RoundedCornerShape(18.dp))
            ) {
                val w = size.width
                val h = size.height
                drawRect(
                    brush = Brush.linearGradient(
                        colors = listOf(Color(0xFF0F172A), Color(0xFF1E3A8A), Color(0xFF2554A8)),
                        start = Offset.Zero,
                        end = Offset(w, h)
                    )
                )
                val stroke = w * 0.042f
                drawLine(
                    color = Color(0xFF38BDF8),
                    start = Offset(w * 0.535f, h * 0.438f),
                    end = Offset(w * 0.800f, h * 0.382f),
                    strokeWidth = stroke,
                    cap = StrokeCap.Round
                )
                drawLine(
                    color = Color(0xFF34D399),
                    start = Offset(w * 0.570f, h * 0.508f),
                    end = Offset(w * 0.825f, h * 0.508f),
                    strokeWidth = stroke,
                    cap = StrokeCap.Round
                )
                drawLine(
                    color = Color(0xFFFBBF24),
                    start = Offset(w * 0.602f, h * 0.578f),
                    end = Offset(w * 0.800f, h * 0.634f),
                    strokeWidth = stroke,
                    cap = StrokeCap.Round
                )
                val apex = Offset(w * 0.468f, h * 0.242f)
                val leftBase = Offset(w * 0.242f, h * 0.720f)
                val rightBase = Offset(w * 0.648f, h * 0.720f)
                val center = Offset(w * 0.445f, h * 0.558f)

                drawPath(
                    path = Path().apply {
                        moveTo(apex.x, apex.y)
                        lineTo(leftBase.x, leftBase.y)
                        lineTo(center.x, center.y)
                        close()
                    },
                    color = Color.White.copy(alpha = 0.97f)
                )
                drawPath(
                    path = Path().apply {
                        moveTo(apex.x, apex.y)
                        lineTo(rightBase.x, rightBase.y)
                        lineTo(center.x, center.y)
                        close()
                    },
                    color = Color(0xFF93C5FD).copy(alpha = 0.92f)
                )
                drawPath(
                    path = Path().apply {
                        moveTo(leftBase.x, leftBase.y)
                        lineTo(rightBase.x, rightBase.y)
                        lineTo(center.x, center.y)
                        close()
                    },
                    color = Color(0xFF3B82F6).copy(alpha = 0.96f)
                )
            }
            Spacer(modifier = Modifier.height(14.dp))
            Text(
                text = "棱题 · PrismQ",
                fontSize = 26.sp,
                fontWeight = FontWeight.Bold,
                letterSpacing = (-0.5).sp,
                color = palette.textPrimary
            )
            Spacer(modifier = Modifier.height(4.dp))
            Text(
                text = "极简 AI 刷题与动态均衡组卷",
                fontSize = 13.sp,
                color = palette.textSecondary,
                textAlign = TextAlign.Center
            )

            Spacer(modifier = Modifier.height(24.dp))

            if (needsSetup) {
                KsbBanner(
                    text = "系统首次初始化：当前尚无用户，注册的首个账号将自动成为系统管理员（admin）。",
                    isError = false
                )
                Spacer(modifier = Modifier.height(14.dp))
            } else if (!allowRegistration) {
                KsbBanner(
                    text = "系统管理员已关闭公开自助注册，请使用已分配账号登录。",
                    isError = false
                )
                Spacer(modifier = Modifier.height(14.dp))
            }

            KsbCard(
                cornerRadius = 22.dp,
                contentPadding = PaddingValues(20.dp)
            ) {
                if (authMode == "reset") {
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.SpaceBetween,
                        verticalAlignment = Alignment.CenterVertically
                    ) {
                        Text(
                            text = "通过邮箱重置密码",
                            fontSize = 17.sp,
                            fontWeight = FontWeight.Bold,
                            color = palette.textPrimary
                        )
                        TextButton(onClick = {
                            authMode = "login"
                            errorMsg = null
                            infoMsg = null
                        }) {
                            Text("返回登录", fontSize = 12.sp, color = palette.brand)
                        }
                    }
                    Spacer(modifier = Modifier.height(10.dp))
                } else if (needsSetup || allowRegistration) {
                    KsbSegmentedControl(
                        items = listOf(
                            "login" to "账号登录",
                            "register" to if (needsSetup) "创建管理员" else "注册新账号"
                        ),
                        selectedKey = authMode,
                        onSelect = { key ->
                            authMode = key
                            errorMsg = null
                            infoMsg = null
                        }
                    )
                    Spacer(modifier = Modifier.height(18.dp))
                } else {
                    Text(
                        text = "账号登录",
                        fontSize = 17.sp,
                        fontWeight = FontWeight.Bold,
                        color = palette.textPrimary
                    )
                    Spacer(modifier = Modifier.height(14.dp))
                }

                if (infoMsg != null) {
                    KsbBanner(text = infoMsg!!, isError = false)
                    Spacer(modifier = Modifier.height(10.dp))
                }
                if (errorMsg != null) {
                    KsbBanner(text = errorMsg!!, isError = true)
                    Spacer(modifier = Modifier.height(12.dp))
                }

                val authFieldColors = OutlinedTextFieldDefaults.colors(
                    focusedBorderColor = palette.brand,
                    unfocusedBorderColor = Color.Transparent,
                    focusedContainerColor = palette.cardElevated,
                    unfocusedContainerColor = palette.cardElevated
                )

                when (authMode) {
                    "login" -> {
                        OutlinedTextField(
                            value = account,
                            onValueChange = { account = it },
                            label = { Text("用户名或邮箱") },
                            singleLine = true,
                            shape = RoundedCornerShape(14.dp),
                            colors = authFieldColors,
                            modifier = Modifier.fillMaxWidth()
                        )
                        Spacer(modifier = Modifier.height(12.dp))
                        OutlinedTextField(
                            value = password,
                            onValueChange = { password = it },
                            label = { Text("密码") },
                            visualTransformation = PasswordVisualTransformation(),
                            singleLine = true,
                            shape = RoundedCornerShape(14.dp),
                            colors = authFieldColors,
                            modifier = Modifier.fillMaxWidth()
                        )
                        if (emailEnabled) {
                            Row(
                                modifier = Modifier.fillMaxWidth(),
                                horizontalArrangement = Arrangement.End
                            ) {
                                TextButton(onClick = {
                                    authMode = "reset"
                                    if (account.contains("@")) email = account.trim()
                                    password = ""
                                    emailCode = ""
                                    errorMsg = null
                                    infoMsg = null
                                }) {
                                    Text("忘记密码？", fontSize = 12.sp, color = palette.brand)
                                }
                            }
                        } else {
                            Spacer(modifier = Modifier.height(20.dp))
                        }
                        KsbPrimaryButton(
                            text = "登录",
                            loading = submitting,
                            modifier = Modifier
                                .fillMaxWidth()
                                .height(48.dp),
                            onClick = {
                                if (account.isBlank() || password.isBlank()) {
                                    errorMsg = "请填写账号和密码"
                                    return@KsbPrimaryButton
                                }
                                submitting = true
                                errorMsg = null
                                infoMsg = null
                                scope.launch {
                                    val res = viewModel.login(account, password)
                                    submitting = false
                                    res.onFailure { errorMsg = it.message }
                                }
                            }
                        )
                    }
                    "register" -> {
                        OutlinedTextField(
                            value = username,
                            onValueChange = { username = it },
                            label = { Text("用户名（3~32 位字母/数字/下划线）") },
                            singleLine = true,
                            shape = RoundedCornerShape(14.dp),
                            colors = authFieldColors,
                            modifier = Modifier.fillMaxWidth()
                        )
                        Spacer(modifier = Modifier.height(10.dp))
                        OutlinedTextField(
                            value = email,
                            onValueChange = { email = it },
                            label = { Text("邮箱（选填，用于找回密码）") },
                            singleLine = true,
                            shape = RoundedCornerShape(14.dp),
                            colors = authFieldColors,
                            modifier = Modifier.fillMaxWidth()
                        )
                        Spacer(modifier = Modifier.height(6.dp))
                        Text(
                            text = "提示：注册无需验证码；但「忘记密码」仅支持通过注册邮箱验证码找回，建议填写常用邮箱。",
                            fontSize = 11.sp,
                            lineHeight = 16.sp,
                            color = palette.warning
                        )
                        if (requireEmailVerification) {
                            Spacer(modifier = Modifier.height(10.dp))
                            Row(
                                modifier = Modifier.fillMaxWidth(),
                                horizontalArrangement = Arrangement.spacedBy(8.dp),
                                verticalAlignment = Alignment.CenterVertically
                            ) {
                                OutlinedTextField(
                                    value = emailCode,
                                    onValueChange = { input -> emailCode = input.filter { it.isDigit() }.take(6) },
                                    label = { Text("邮箱验证码") },
                                    singleLine = true,
                                    shape = RoundedCornerShape(14.dp),
                                    colors = authFieldColors,
                                    modifier = Modifier.weight(1f)
                                )
                                KsbOutlineButton(
                                    text = if (cooldownSec > 0) "${cooldownSec}s" else if (sendingCode) "发送中" else "获取验证码",
                                    enabled = !sendingCode && cooldownSec == 0 && email.contains("@"),
                                    onClick = {
                                        sendingCode = true
                                        errorMsg = null
                                        infoMsg = null
                                        scope.launch {
                                            viewModel.sendEmailCode(email, "register")
                                                .onSuccess { res ->
                                                    cooldownSec = res.cooldownSeconds
                                                    infoMsg = "验证码已发送至 ${email.trim()}，${res.expiresInMinutes} 分钟内有效"
                                                }
                                                .onFailure { errorMsg = it.message }
                                            sendingCode = false
                                        }
                                    }
                                )
                            }
                        }
                        Spacer(modifier = Modifier.height(10.dp))
                        OutlinedTextField(
                            value = nickname,
                            onValueChange = { nickname = it },
                            label = { Text("显示昵称（选填）") },
                            singleLine = true,
                            shape = RoundedCornerShape(14.dp),
                            colors = authFieldColors,
                            modifier = Modifier.fillMaxWidth()
                        )
                        Spacer(modifier = Modifier.height(10.dp))
                        OutlinedTextField(
                            value = password,
                            onValueChange = { password = it },
                            label = { Text("设置密码（至少 6 位）") },
                            visualTransformation = PasswordVisualTransformation(),
                            singleLine = true,
                            shape = RoundedCornerShape(14.dp),
                            colors = authFieldColors,
                            modifier = Modifier.fillMaxWidth()
                        )
                        Spacer(modifier = Modifier.height(20.dp))
                        KsbPrimaryButton(
                            text = if (needsSetup) "注册首位管理员并进入" else "注册并登录",
                            loading = submitting,
                            modifier = Modifier
                                .fillMaxWidth()
                                .height(48.dp),
                            onClick = {
                                val cleanEmail = email.trim()
                                if (username.isBlank() || password.length < 6) {
                                    errorMsg = "请填写有效用户名及不少于 6 位的密码"
                                    return@KsbPrimaryButton
                                }
                                if (cleanEmail.isNotEmpty() && !cleanEmail.contains("@")) {
                                    errorMsg = "若填写邮箱，请输入有效格式"
                                    return@KsbPrimaryButton
                                }
                                if (requireEmailVerification && (cleanEmail.isEmpty() || emailCode.length != 6)) {
                                    errorMsg = "当前策略需填写邮箱与 6 位邮箱验证码"
                                    return@KsbPrimaryButton
                                }
                                submitting = true
                                errorMsg = null
                                infoMsg = null
                                scope.launch {
                                    val res = viewModel.register(username, email, password, nickname, emailCode)
                                    submitting = false
                                    res.onFailure { errorMsg = it.message }
                                }
                            }
                        )
                    }
                    else -> {
                        OutlinedTextField(
                            value = email,
                            onValueChange = { email = it },
                            label = { Text("注册邮箱地址") },
                            singleLine = true,
                            shape = RoundedCornerShape(14.dp),
                            colors = authFieldColors,
                            modifier = Modifier.fillMaxWidth()
                        )
                        Spacer(modifier = Modifier.height(10.dp))
                        Row(
                            modifier = Modifier.fillMaxWidth(),
                            horizontalArrangement = Arrangement.spacedBy(8.dp),
                            verticalAlignment = Alignment.CenterVertically
                        ) {
                            OutlinedTextField(
                                value = emailCode,
                                onValueChange = { input -> emailCode = input.filter { it.isDigit() }.take(6) },
                                label = { Text("6 位邮箱验证码") },
                                singleLine = true,
                                shape = RoundedCornerShape(14.dp),
                                colors = authFieldColors,
                                modifier = Modifier.weight(1f)
                            )
                            KsbOutlineButton(
                                text = if (cooldownSec > 0) "${cooldownSec}s" else if (sendingCode) "发送中" else "获取验证码",
                                enabled = !sendingCode && cooldownSec == 0 && email.contains("@"),
                                onClick = {
                                    sendingCode = true
                                    errorMsg = null
                                    infoMsg = null
                                    scope.launch {
                                        viewModel.sendEmailCode(email, "reset_password")
                                            .onSuccess { res ->
                                                cooldownSec = res.cooldownSeconds
                                                infoMsg = "重置验证码已发送至 ${email.trim()}，${res.expiresInMinutes} 分钟内有效"
                                            }
                                            .onFailure { errorMsg = it.message }
                                        sendingCode = false
                                    }
                                }
                            )
                        }
                        Spacer(modifier = Modifier.height(10.dp))
                        OutlinedTextField(
                            value = password,
                            onValueChange = { password = it },
                            label = { Text("设置新密码（至少 6 位）") },
                            visualTransformation = PasswordVisualTransformation(),
                            singleLine = true,
                            shape = RoundedCornerShape(14.dp),
                            colors = authFieldColors,
                            modifier = Modifier.fillMaxWidth()
                        )
                        Spacer(modifier = Modifier.height(20.dp))
                        KsbPrimaryButton(
                            text = "确认重置密码",
                            loading = submitting,
                            modifier = Modifier
                                .fillMaxWidth()
                                .height(48.dp),
                            onClick = {
                                if (!email.contains("@") || emailCode.length != 6 || password.length < 6) {
                                    errorMsg = "请填写邮箱、6 位验证码及不少于 6 位的新密码"
                                    return@KsbPrimaryButton
                                }
                                submitting = true
                                errorMsg = null
                                infoMsg = null
                                scope.launch {
                                    viewModel.resetPassword(email, emailCode, password)
                                        .onSuccess {
                                            account = email.trim()
                                            password = ""
                                            emailCode = ""
                                            authMode = "login"
                                            infoMsg = "密码已重置，请使用新密码登录"
                                        }
                                        .onFailure { errorMsg = it.message }
                                    submitting = false
                                }
                            }
                        )
                    }
                }
            }
        }
    }
}
