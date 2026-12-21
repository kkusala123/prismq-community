package com.prismq.app.ui

import android.app.Application
import android.os.SystemClock
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.lifecycle.AndroidViewModel
import androidx.lifecycle.viewModelScope
import com.prismq.app.BuildConfig
import com.prismq.app.data.local.AppPreferences
import com.prismq.app.data.model.AppUpdateReleaseDto
import com.prismq.app.data.model.ExamQuickPresetDto
import com.prismq.app.data.model.HeartbeatRequest
import com.prismq.app.data.model.LoginRequest
import com.prismq.app.data.model.PublicUser
import com.prismq.app.data.model.RegisterRequest
import com.prismq.app.data.model.ResourcePackConfigDto
import com.prismq.app.data.model.ResourcePackInfoDto
import com.prismq.app.data.model.ResourcePackNoticeBannerDto
import com.prismq.app.data.model.SharedBankUpdateItem
import com.prismq.app.data.remote.ApiClient
import com.prismq.app.data.remote.KaoshibaoApi
import com.prismq.app.util.ApkInstallResult
import com.prismq.app.util.AppUpdateManager
import com.prismq.app.util.ResourcePackManager
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import retrofit2.HttpException
import java.io.File
import java.util.UUID
import java.util.concurrent.atomic.AtomicLong

data class PracticeLaunchParams(
    val bankId: String = "all",
    val mode: String = "sequential",
    val recite: Boolean = false,
    val chapterId: String? = null,
    val type: String? = null,
    val difficultyTier: String? = null,
    val minStar: Int = 0,
    val launchId: Long = 0L
) {
    companion object {
        fun create(
            bankId: String,
            mode: String = "sequential",
            recite: Boolean = false,
            chapterId: String? = null,
            type: String? = null,
            difficultyTier: String? = null,
            minStar: Int = 0,
            launchId: Long = 0L
        ): PracticeLaunchParams = PracticeLaunchParams(
            bankId = bankId.trim().ifEmpty { "all" },
            mode = mode.trim().ifEmpty { "sequential" },
            recite = recite,
            chapterId = chapterId?.trim()?.takeIf { it.isNotEmpty() },
            type = type?.trim()?.takeIf { it.isNotEmpty() },
            difficultyTier = difficultyTier?.trim()?.takeIf { it.isNotEmpty() },
            minStar = minStar.coerceAtLeast(0),
            launchId = launchId
        )
    }
}

class MainViewModel(application: Application) : AndroidViewModel(application) {
    private val prefs = AppPreferences(application)
    private val practiceLaunchCounter = AtomicLong(0L)

    var isInitializing by mutableStateOf(true)
        private set
    val serverUrl: String = AppPreferences.FIXED_SERVER_URL
    var currentUser by mutableStateOf<PublicUser?>(null)
        private set
    var darkMode by mutableStateOf(false)
        private set
    var ptaTheme by mutableStateOf(false)
        private set
    val effectivePtaTheme: Boolean
        get() = currentUser?.role == "admin" && ptaTheme
    var fontSize by mutableStateOf("md")
        private set
    var eyeCare by mutableStateOf(false)
        private set
    var autoNextDelayMs by mutableIntStateOf(650)
        private set
    var switchAnimationMs by mutableIntStateOf(260)
        private set
    var authBannerError by mutableStateOf<String?>(null)
        private set

    var availableUpdate by mutableStateOf<AppUpdateReleaseDto?>(null)
        private set
    var updateDialogVisible by mutableStateOf(false)
        private set
    var isCheckingUpdate by mutableStateOf(false)
        private set
    var isDownloadingUpdate by mutableStateOf(false)
        private set
    var updateDownloadProgress by mutableFloatStateOf(0f)
        private set
    var updateStatusMessage by mutableStateOf<String?>(null)
        private set
    var downloadedApkFile by mutableStateOf<File?>(null)
        private set
    private var dismissedVersionTag: String = ""

    // 资源包热更新（免重装 APK 防风控）
    var activePackVersionCode by mutableIntStateOf(0)
        private set
    var activePackVersionName by mutableStateOf("")
        private set
    var activeResourceConfig by mutableStateOf<ResourcePackConfigDto>(ResourcePackManager.builtinConfig())
        private set
    var availableResourcePack by mutableStateOf<ResourcePackInfoDto?>(null)
        private set
    var isCheckingResourcePack by mutableStateOf(false)
        private set
    var isApplyingResourcePack by mutableStateOf(false)
        private set
    var resourcePackProgress by mutableFloatStateOf(0f)
        private set
    var resourcePackStatusMessage by mutableStateOf<String?>(null)
        private set
    private var dismissedNoticeBannerId by mutableStateOf("")
    var hybridWebMode by mutableStateOf(true)
        private set
    var webBundleRevision by mutableIntStateOf(0)
        private set
    var cachedAuthToken by mutableStateOf("")
        private set
    var practiceLaunchParams by mutableStateOf(PracticeLaunchParams())
        private set
    var pendingShareCode by mutableStateOf<String?>(null)
        private set
    var sharedBankUpdates by mutableStateOf<List<SharedBankUpdateItem>>(emptyList())
        private set
    var sharedBankUpdatesDialogVisible by mutableStateOf(false)
        private set
    private var lastPromptedUpdateSignature: String = ""
    private var lastActivityElapsedMs: Long = SystemClock.elapsedRealtime()
    private val bufferedUsageBuckets = mutableMapOf("general" to 0, "practice" to 0, "exam" to 0)

    fun enqueuePendingShareCode(raw: String?) {
        val code = com.prismq.app.util.ShareCodeParser.extractCode(raw.orEmpty())
        if (code.isNotEmpty()) {
            pendingShareCode = code
        }
    }

    fun clearPendingShareCode() {
        pendingShareCode = null
    }

    fun setPracticeLaunchParams(
        bankId: String,
        mode: String = "sequential",
        recite: Boolean = false,
        chapterId: String? = null,
        type: String? = null,
        difficultyTier: String? = null,
        minStar: Int = 0
    ) {
        practiceLaunchParams = PracticeLaunchParams.create(
            bankId = bankId,
            mode = mode,
            recite = recite,
            chapterId = chapterId,
            type = type,
            difficultyTier = difficultyTier,
            minStar = minStar,
            launchId = practiceLaunchCounter.incrementAndGet()
        )
    }

    init {
        viewModelScope.launch {
            val (packVer, packName) = prefs.readResourcePackState()
            activePackVersionCode = packVer
            activePackVersionName = packName
            activeResourceConfig = ResourcePackManager.loadActiveConfig(getApplication(), packVer)
            dismissedNoticeBannerId = prefs.readDismissedNoticeId()
            hybridWebMode = prefs.readHybridModeEnabled()

            val (token, storedUserId) = prefs.readSession()
            cachedAuthToken = token
            if (storedUserId.isNotBlank()) {
                val cached = prefs.readUserPrefs(storedUserId)
                fontSize = cached.fontSize
                eyeCare = cached.eyeCare
                darkMode = cached.darkMode
                ptaTheme = cached.ptaTheme
                autoNextDelayMs = cached.autoNextDelayMs
                switchAnimationMs = cached.switchAnimationMs
            }
            ApiClient.updateToken(token)
            if (token.isNotBlank()) {
                try {
                    val res = ApiClient.getApi().me()
                    activateUserSession(res.user, token)
                } catch (e: Exception) {
                    if (e is HttpException && (e.code() == 401 || e.code() == 403)) {
                        val msg = ApiClient.parseError(e)
                        clearSessionState(if (e.code() == 403) msg else null)
                    }
                }
            }
            isInitializing = false
            checkAppUpdate(manual = false)
            checkResourcePackUpdate(manual = false)
            viewModelScope.launch {
                AppUpdateManager.observeUpdateStream(
                    currentVersion = BuildConfig.VERSION_NAME,
                    currentVersionCode = BuildConfig.VERSION_CODE,
                    getCurrentPackVersion = { activePackVersionCode },
                    onUpdateReceived = { release ->
                        onUpdateDiscovered(release, fromPush = true)
                    },
                    onResourcePackReceived = { pack ->
                        onResourcePackDiscovered(pack)
                    }
                )
            }
        }
    }

    private fun onUpdateDiscovered(release: AppUpdateReleaseDto, fromPush: Boolean) {
        if (!AppUpdateManager.isNewerVersion(
                latestVersion = release.versionName,
                latestCode = release.versionCode,
                currentVersion = BuildConfig.VERSION_NAME,
                currentCode = BuildConfig.VERSION_CODE
            )
        ) {
            return
        }
        val prevTag = availableUpdate?.tagName
        availableUpdate = release
        updateStatusMessage = null
        if (prevTag != release.tagName || release.forceUpdate) {
            AppUpdateManager.showUpdateNotification(getApplication(), release)
        }
        if (release.forceUpdate || dismissedVersionTag != release.tagName || !fromPush) {
            updateDialogVisible = true
        }
    }

    fun openAvailableUpdatePrompt() {
        if (availableUpdate != null) {
            updateDialogVisible = true
        } else {
            checkAppUpdate(manual = true)
        }
    }

    fun dismissUpdateDialog() {
        val current = availableUpdate
        if (current?.forceUpdate == true && isDownloadingUpdate.not()) return
        if (current != null) {
            dismissedVersionTag = current.tagName
        }
        updateDialogVisible = false
    }

    fun checkAppUpdate(
        manual: Boolean,
        onResult: ((String) -> Unit)? = null,
        onError: ((String) -> Unit)? = null
    ) {
        if (isCheckingUpdate) return
        viewModelScope.launch {
            isCheckingUpdate = true
            try {
                val res = api().getLatestAppUpdate(
                    currentVersion = BuildConfig.VERSION_NAME,
                    currentVersionCode = BuildConfig.VERSION_CODE
                )
                val latest = res.latest
                val hasNewer = res.hasUpdate && latest != null && AppUpdateManager.isNewerVersion(
                    latestVersion = latest.versionName,
                    latestCode = latest.versionCode,
                    currentVersion = BuildConfig.VERSION_NAME,
                    currentCode = BuildConfig.VERSION_CODE
                )
                if (hasNewer && latest != null) {
                    dismissedVersionTag = ""
                    onUpdateDiscovered(latest, fromPush = false)
                    onResult?.invoke("发现新版本 v${AppUpdateManager.normalizeVersion(latest.versionName)}")
                } else {
                    availableUpdate = null
                    if (manual) {
                        onResult?.invoke("当前已是最新版本 (v${BuildConfig.VERSION_NAME})")
                    }
                }
            } catch (e: Exception) {
                if (manual) {
                    val errText = ApiClient.parseError(e)
                    if (onError != null) {
                        onError.invoke(errText)
                    } else {
                        onResult?.invoke(errText)
                    }
                }
            } finally {
                isCheckingUpdate = false
            }
        }
    }

    fun downloadAndInstallUpdate() {
        val release = availableUpdate ?: return
        if (isDownloadingUpdate) return
        val cached = downloadedApkFile
        if (cached != null && cached.exists()) {
            when (val installRes = AppUpdateManager.installApk(getApplication(), cached)) {
                ApkInstallResult.Launched -> {
                    updateStatusMessage = "已调起系统安装器，请按提示完成安装"
                }
                ApkInstallResult.NeedsPermission -> {
                    updateStatusMessage = "请在系统设置中允许「安装未知应用」后，再次点击安装"
                }
                is ApkInstallResult.Error -> {
                    downloadedApkFile = null
                    updateStatusMessage = installRes.message
                }
            }
            return
        }

        viewModelScope.launch {
            isDownloadingUpdate = true
            updateDownloadProgress = 0f
            updateStatusMessage = "正在从服务端下载安装包..."
            try {
                val apkFile = AppUpdateManager.downloadAndVerifyApk(
                    context = getApplication(),
                    release = release,
                    onProgress = { progress -> updateDownloadProgress = progress }
                )
                downloadedApkFile = apkFile
                when (val installRes = AppUpdateManager.installApk(getApplication(), apkFile)) {
                    ApkInstallResult.Launched -> {
                        updateStatusMessage = "安装包校验通过，已调起系统安装界面"
                    }
                    ApkInstallResult.NeedsPermission -> {
                        updateStatusMessage = "已完成下载，请授权「安装未知应用」后再次点击安装"
                    }
                    is ApkInstallResult.Error -> {
                        updateStatusMessage = installRes.message
                    }
                }
            } catch (e: Exception) {
                updateStatusMessage = e.localizedMessage ?: "下载安装包失败"
            } finally {
                isDownloadingUpdate = false
            }
        }
    }

    suspend fun adminSyncAndPushUpdate(): Result<String> {
        return try {
            val res = api().syncAdminAppUpdate()
            val ver = res.latest?.versionName?.ifBlank { res.latest.tagName } ?: "最新"
            if (!res.ok) {
                Result.failure(Exception(res.error ?: "扫描服务器安装包失败"))
            } else if (res.latest == null) {
                Result.failure(Exception("服务器暂未上传任何 APK 安装包"))
            } else {
                checkAppUpdate(manual = false)
                Result.success("已发布服务器 v$ver 并向 ${res.pushedClients} 个在线端推送更新提醒")
            }
        } catch (e: Exception) {
            Result.failure(Exception(ApiClient.parseError(e)))
        }
    }

    fun effectiveExamPresets(): List<ExamQuickPresetDto> {
        val list = activeResourceConfig.examPresets
        return list.ifEmpty { ResourcePackManager.BUILTIN_EXAM_PRESETS }
    }

    fun activeNoticeBanner(): ResourcePackNoticeBannerDto? {
        val banner = activeResourceConfig.noticeBanner ?: return null
        if (!banner.enabled) return null
        if (banner.id.isNotBlank() && banner.id == dismissedNoticeBannerId) return null
        if (banner.title.isBlank() && banner.message.isBlank()) return null
        return banner
    }

    fun dismissNoticeBanner(id: String) {
        dismissedNoticeBannerId = id
        viewModelScope.launch {
            prefs.saveDismissedNoticeId(id)
        }
    }

    private fun onResourcePackDiscovered(pack: ResourcePackInfoDto) {
        if (pack.versionCode <= activePackVersionCode) return
        if (pack.minAppVersionCode > 0 && BuildConfig.VERSION_CODE < pack.minAppVersionCode) return
        availableResourcePack = pack
        if (pack.silentUpdate && !isApplyingResourcePack) {
            applyAvailableResourcePack(silent = true)
        }
    }

    fun checkResourcePackUpdate(
        manual: Boolean,
        onResult: ((String) -> Unit)? = null,
        onError: ((String) -> Unit)? = null
    ) {
        if (isCheckingResourcePack) return
        viewModelScope.launch {
            isCheckingResourcePack = true
            try {
                val res = api().getLatestResourcePack(
                    currentPackVersion = activePackVersionCode,
                    appVersionCode = BuildConfig.VERSION_CODE
                )
                val latest = res.latest
                if (res.hasUpdate && latest != null && latest.versionCode > activePackVersionCode) {
                    availableResourcePack = latest
                    if (latest.silentUpdate && !isApplyingResourcePack) {
                        applyAvailableResourcePack(
                            silent = true,
                            onResult = onResult,
                            onError = onError
                        )
                    } else if (manual) {
                        onResult?.invoke("发现新资源包 #${latest.versionCode} (v${latest.versionName})，可一键热更生效")
                    }
                } else {
                    availableResourcePack = null
                    if (manual) {
                        val verText = if (activePackVersionCode > 0) "#$activePackVersionCode" else "内置默认"
                        onResult?.invoke("资源包已是最新（当前 $verText）")
                    }
                }
            } catch (e: Exception) {
                if (manual) {
                    val errText = ApiClient.parseError(e)
                    onError?.invoke(errText) ?: onResult?.invoke(errText)
                }
            } finally {
                isCheckingResourcePack = false
            }
        }
    }

    fun applyAvailableResourcePack(
        silent: Boolean = false,
        onResult: ((String) -> Unit)? = null,
        onError: ((String) -> Unit)? = null
    ) {
        val pack = availableResourcePack ?: return
        if (isApplyingResourcePack) return
        viewModelScope.launch {
            isApplyingResourcePack = true
            resourcePackProgress = 0f
            if (!silent) {
                resourcePackStatusMessage = "正在下载并校验资源热更新包..."
            }
            try {
                val config = ResourcePackManager.downloadAndApplyPack(
                    context = getApplication(),
                    pack = pack,
                    onProgress = { p -> resourcePackProgress = p }
                )
                prefs.saveResourcePackState(pack.versionCode, pack.versionName, pack.sha256)
                activePackVersionCode = pack.versionCode
                activePackVersionName = pack.versionName
                activeResourceConfig = config
                availableResourcePack = null
                if (pack.hasWebBundle == true || ResourcePackManager.hasWebBundle(getApplication(), pack.versionCode)) {
                    webBundleRevision += 1
                }
                val msg = "资源包 #${pack.versionCode} 已热更新生效（免重装 APK）"
                resourcePackStatusMessage = if (silent) null else msg
                onResult?.invoke(msg)
            } catch (e: Exception) {
                val err = e.localizedMessage ?: "资源包热更新失败"
                if (!silent) resourcePackStatusMessage = err
                onError?.invoke(err)
            } finally {
                isApplyingResourcePack = false
            }
        }
    }

    fun resetResourcePack(onResult: ((String) -> Unit)? = null) {
        viewModelScope.launch {
            ResourcePackManager.clearAllPacks(getApplication())
            prefs.clearResourcePackState()
            activePackVersionCode = 0
            activePackVersionName = ""
            activeResourceConfig = ResourcePackManager.builtinConfig()
            availableResourcePack = null
            webBundleRevision += 1
            resourcePackStatusMessage = "已恢复内置默认资源包"
            onResult?.invoke("已重置为内置默认资源")
        }
    }

    fun setHybridWebModeEnabled(enabled: Boolean) {
        hybridWebMode = enabled
        viewModelScope.launch {
            prefs.saveHybridModeEnabled(enabled)
        }
    }

    fun syncAuthTokenFromWeb(token: String) {
        val clean = token.trim()
        if (clean == cachedAuthToken) return
        cachedAuthToken = clean
        ApiClient.updateToken(clean)
        viewModelScope.launch {
            if (clean.isEmpty()) {
                clearSessionState(null)
            } else {
                withContext(NonCancellable) {
                    prefs.saveAuthSession(clean, currentUser?.id.orEmpty())
                }
                try {
                    val res = api().me()
                    activateUserSession(res.user, clean)
                } catch (e: Exception) {
                    if (e is HttpException && (e.code() == 401 || e.code() == 403)) {
                        val msg = ApiClient.parseError(e)
                        clearSessionState(if (e.code() == 403) msg else null)
                    }
                }
            }
        }
    }

    fun api(): KaoshibaoApi = ApiClient.getApi()

    private suspend fun activateUserSession(user: PublicUser, token: String? = null) {
        if (token != null) {
            cachedAuthToken = token
            prefs.saveAuthSession(token, user.id)
            ApiClient.updateToken(token)
        }
        val userPrefs = prefs.readUserPrefs(user.id)
        fontSize = userPrefs.fontSize
        eyeCare = userPrefs.eyeCare
        darkMode = userPrefs.darkMode
        ptaTheme = if (user.role == "admin") userPrefs.ptaTheme else false
        val delay = user.settings.autoNextDelayMs.coerceIn(150, 2500)
        val anim = user.settings.switchAnimationMs.coerceIn(0, 600)
        autoNextDelayMs = delay
        switchAnimationMs = anim
        prefs.savePracticeTiming(user.id, delay, anim)
        currentUser = user
        authBannerError = null
    }

    private suspend fun clearSessionState(errorBanner: String? = null) {
        cachedAuthToken = ""
        prefs.clearAuth()
        prefs.clearUserTempCaches()
        ApiClient.updateToken("")
        currentUser = null
        darkMode = false
        ptaTheme = false
        fontSize = "md"
        eyeCare = false
        autoNextDelayMs = 650
        switchAnimationMs = 260
        practiceLaunchParams = PracticeLaunchParams()
        sharedBankUpdates = emptyList()
        sharedBankUpdatesDialogVisible = false
        lastPromptedUpdateSignature = ""
        bufferedUsageBuckets.keys.forEach { bufferedUsageBuckets[it] = 0 }
        authBannerError = errorBanner
    }

    suspend fun login(account: String, password: String): Result<PublicUser> {
        return try {
            val res = api().login(LoginRequest(account = account.trim(), password = password))
            activateUserSession(res.user, res.token)
            Result.success(res.user)
        } catch (e: Exception) {
            Result.failure(Exception(ApiClient.parseError(e)))
        }
    }

    suspend fun register(
        username: String,
        email: String,
        password: String,
        nickname: String,
        emailCode: String = ""
    ): Result<PublicUser> {
        return try {
            val res = api().register(
                RegisterRequest(
                    username = username.trim(),
                    email = email.trim(),
                    password = password,
                    nickname = nickname.trim(),
                    emailCode = emailCode.trim()
                )
            )
            activateUserSession(res.user, res.token)
            Result.success(res.user)
        } catch (e: Exception) {
            Result.failure(Exception(ApiClient.parseError(e)))
        }
    }

    suspend fun sendEmailCode(email: String, purpose: String): Result<com.prismq.app.data.model.SendEmailCodeResponse> {
        return try {
            val res = api().sendEmailCode(
                com.prismq.app.data.model.SendEmailCodeRequest(
                    email = email.trim(),
                    purpose = purpose
                )
            )
            Result.success(res)
        } catch (e: Exception) {
            Result.failure(Exception(ApiClient.parseError(e)))
        }
    }

    suspend fun resetPassword(email: String, code: String, newPassword: String): Result<Unit> {
        return try {
            api().resetPassword(
                com.prismq.app.data.model.ResetPasswordRequest(
                    email = email.trim(),
                    code = code.trim(),
                    newPassword = newPassword
                )
            )
            Result.success(Unit)
        } catch (e: Exception) {
            Result.failure(Exception(ApiClient.parseError(e)))
        }
    }

    fun refreshUser() {
        viewModelScope.launch {
            try {
                val res = api().me()
                activateUserSession(res.user)
            } catch (e: Exception) {
                if (e is HttpException && (e.code() == 401 || e.code() == 403)) {
                    clearSessionState(ApiClient.parseError(e))
                }
            }
        }
    }

    fun replaceUser(user: PublicUser) {
        viewModelScope.launch {
            activateUserSession(user)
        }
    }

    fun toggleDarkMode() {
        val next = !darkMode
        darkMode = next
        val uid = currentUser?.id ?: return
        viewModelScope.launch {
            prefs.saveDarkMode(uid, next)
        }
    }

    fun setDarkModeEnabled(enabled: Boolean) {
        darkMode = enabled
        val uid = currentUser?.id ?: return
        viewModelScope.launch {
            prefs.saveDarkMode(uid, enabled)
        }
    }

    fun setPtaThemeEnabled(enabled: Boolean) {
        val user = currentUser ?: return
        if (user.role != "admin") {
            ptaTheme = false
            return
        }
        ptaTheme = enabled
        viewModelScope.launch {
            prefs.savePtaTheme(user.id, enabled)
        }
    }

    fun togglePtaTheme() {
        setPtaThemeEnabled(!effectivePtaTheme)
    }

    fun updatePracticeAppearance(nextFontSize: String, nextEyeCare: Boolean) {
        fontSize = nextFontSize
        eyeCare = nextEyeCare
        val uid = currentUser?.id ?: return
        viewModelScope.launch {
            prefs.savePracticeStyle(uid, nextFontSize, nextEyeCare)
        }
    }

    fun updatePracticeTiming(nextAutoNextDelayMs: Int, nextSwitchAnimationMs: Int) {
        val safeDelay = nextAutoNextDelayMs.coerceIn(150, 2500)
        val safeAnim = nextSwitchAnimationMs.coerceIn(0, 600)
        autoNextDelayMs = safeDelay
        switchAnimationMs = safeAnim
        val uid = currentUser?.id ?: return
        viewModelScope.launch {
            prefs.savePracticeTiming(uid, safeDelay, safeAnim)
        }
    }

    fun touchUsageActivity() {
        lastActivityElapsedMs = SystemClock.elapsedRealtime()
    }

    fun isUsageIdle(limitMs: Long): Boolean {
        return (SystemClock.elapsedRealtime() - lastActivityElapsedMs) > limitMs
    }

    fun addUsageSecond(mode: String, seconds: Int = 1): Int {
        if (currentUser == null || seconds <= 0) return 0
        val key = if (mode == "practice" || mode == "exam") mode else "general"
        synchronized(bufferedUsageBuckets) {
            bufferedUsageBuckets[key] = ((bufferedUsageBuckets[key] ?: 0) + seconds).coerceAtMost(120)
            return bufferedUsageBuckets.values.sum()
        }
    }

    fun pendingUsageTotalSeconds(): Int = synchronized(bufferedUsageBuckets) {
        bufferedUsageBuckets.values.sum()
    }

    fun flushUsageBuckets(mode: String, path: String) {
        if (currentUser == null) return
        val snapshot: Map<String, Int>
        synchronized(bufferedUsageBuckets) {
            val g = (bufferedUsageBuckets["general"] ?: 0).coerceIn(0, 180)
            val p = (bufferedUsageBuckets["practice"] ?: 0).coerceIn(0, 180)
            val e = (bufferedUsageBuckets["exam"] ?: 0).coerceIn(0, 180)
            if (g + p + e <= 0) return
            snapshot = mapOf("general" to g, "practice" to p, "exam" to e)
            bufferedUsageBuckets["general"] = 0
            bufferedUsageBuckets["practice"] = 0
            bufferedUsageBuckets["exam"] = 0
        }
        viewModelScope.launch {
            withContext(NonCancellable) {
                reportHeartbeatInternal(snapshot, mode, path)
            }
        }
    }

    private suspend fun reportHeartbeatInternal(
        snapshot: Map<String, Int>,
        mode: String,
        path: String
    ) {
        if (currentUser == null) return
        val total = snapshot.values.sum().coerceIn(0, 180)
        if (total <= 0) return
        try {
            val res = api().heartbeat(
                HeartbeatRequest(
                    deltaSeconds = total,
                    mode = mode,
                    path = path.take(120),
                    buckets = snapshot,
                    clientEventId = UUID.randomUUID().toString()
                )
            )
            currentUser = currentUser?.copy(
                totalActiveSeconds = res.totalActiveSeconds.coerceAtLeast(currentUser?.totalActiveSeconds ?: 0L),
                todayActiveSeconds = res.todayActiveSeconds.coerceAtLeast(currentUser?.todayActiveSeconds ?: 0L)
            )
            if (res.sharedBankUpdateCount > 0) {
                refreshSharedBankUpdates(openIfChanged = true)
            } else if (sharedBankUpdates.isNotEmpty()) {
                sharedBankUpdates = emptyList()
                sharedBankUpdatesDialogVisible = false
            }
        } catch (e: Exception) {
            if (e is HttpException && (e.code() == 401 || e.code() == 403)) {
                clearSessionState(ApiClient.parseError(e))
            } else {
                // 网络异常将秒数退回缓冲，待下次心跳合并补偿
                synchronized(bufferedUsageBuckets) {
                    snapshot.forEach { (k, v) ->
                        bufferedUsageBuckets[k] = ((bufferedUsageBuckets[k] ?: 0) + v).coerceAtMost(120)
                    }
                }
            }
        }
    }

    fun refreshSharedBankUpdates(openIfChanged: Boolean = false) {
        if (currentUser == null) return
        viewModelScope.launch {
            try {
                val res = api().getSharedBankUpdates()
                sharedBankUpdates = res.updates
                if (res.updates.isEmpty()) {
                    sharedBankUpdatesDialogVisible = false
                } else if (openIfChanged) {
                    val sig = res.updates.joinToString("|") { "${it.bankId}:${it.contentVersion}" }
                    if (sig != lastPromptedUpdateSignature) {
                        lastPromptedUpdateSignature = sig
                        sharedBankUpdatesDialogVisible = true
                    }
                }
            } catch (_: Exception) {
                // 静默忽略网络拉取失败
            }
        }
    }

    fun openSharedBankUpdatesDialog() {
        if (sharedBankUpdates.isNotEmpty()) {
            sharedBankUpdatesDialogVisible = true
        }
    }

    fun dismissSharedBankUpdatesDialog() {
        sharedBankUpdatesDialogVisible = false
    }

    fun ackSharedBankUpdate(bankId: String) {
        sharedBankUpdates = sharedBankUpdates.filterNot { it.bankId == bankId }
        if (sharedBankUpdates.isEmpty()) {
            sharedBankUpdatesDialogVisible = false
        }
        viewModelScope.launch {
            try {
                api().ackSharedBankUpdate(bankId)
            } catch (_: Exception) {
            }
        }
    }

    fun ackAllSharedBankUpdates() {
        val current = sharedBankUpdates
        sharedBankUpdates = emptyList()
        sharedBankUpdatesDialogVisible = false
        viewModelScope.launch {
            current.forEach { item ->
                try {
                    api().ackSharedBankUpdate(item.bankId)
                } catch (_: Exception) {
                }
            }
        }
    }

    suspend fun reportHeartbeat(deltaSeconds: Int, mode: String, path: String) {
        if (currentUser == null || deltaSeconds <= 0) return
        val key = if (mode == "practice" || mode == "exam") mode else "general"
        reportHeartbeatInternal(mapOf(key to deltaSeconds.coerceIn(1, 180)), mode, path)
    }

    fun logout() {
        flushUsageBuckets(mode = "general", path = "/android/logout")
        viewModelScope.launch {
            withContext(NonCancellable) {
                val g: Int
                val p: Int
                val e: Int
                synchronized(bufferedUsageBuckets) {
                    g = bufferedUsageBuckets["general"] ?: 0
                    p = bufferedUsageBuckets["practice"] ?: 0
                    e = bufferedUsageBuckets["exam"] ?: 0
                    bufferedUsageBuckets.keys.forEach { bufferedUsageBuckets[it] = 0 }
                }
                if (g + p + e > 0) {
                    reportHeartbeatInternal(
                        mapOf("general" to g, "practice" to p, "exam" to e),
                        "general",
                        "/android/logout"
                    )
                }
                clearSessionState(null)
            }
        }
    }
}
