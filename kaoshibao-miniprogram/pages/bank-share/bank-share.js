const api = require('../../utils/api');
const auth = require('../../utils/auth');
const service = require('../../utils/service');

// 聊天卡片落地页：带 code 进来时「点开即进」——
// 静默登录 → 查码 → 幂等加入 → 直接 redirectTo 题库详情。
// 带口令的题库只保留一次口令输入；口令绝不写进 path。
// 无 code 时退化为原来的「输入分享码加入」手动页。
Page({
    data: {
        authState: 'checking',
        authError: '',
        code: '',
        password: '',
        loading: false,
        joining: false,
        preview: null,
        requiresPassword: false,
        errorText: '',
        tipText: '',
        autoEnter: false,
        entering: false,
        enterTip: '',
    },

    onLoad(options) {
        const opts = options || {};
        const rawCode = opts.code || (opts.scene ? decodeURIComponent(opts.scene) : '');
        const cleanCode = String(rawCode || '').trim().toUpperCase();
        if (cleanCode) {
            this.setData({ code: cleanCode, autoEnter: true });
        }
    },

    onShow() {
        if (this.data.autoEnter) {
            if (!this.autoEnterStarted) {
                this.autoEnterStarted = true;
                this.startAutoEnter();
            }
            return;
        }
        auth.restore(this);
    },

    restore() {
        if (this.data.autoEnter) {
            this.startAutoEnter();
            return;
        }
        auth.restore(this);
    },

    onSignedIn() {
        // 原实现漏传 onAuthed，手动登录后流程不续跑（G2）。
        auth.signedIn(this, () => {
            if (this.data.autoEnter && this.data.code) {
                this.setData({ entering: true, enterTip: '正在进入题库…', errorText: '' });
                this.autoResolve(this.data.code);
            }
        });
    },

    clearSignedOutData() {
        this.setData({ preview: null, errorText: '', tipText: '' });
    },

    onCodeInput(event) {
        this.setData({ code: event.detail.value, errorText: '' });
    },

    onPasswordInput(event) {
        this.setData({ password: event.detail.value, errorText: '' });
    },

    onPullDownRefresh() {
        if (!this.data.code) {
            wx.stopPullDownRefresh();
            return;
        }
        if (this.data.autoEnter) {
            if (this.data.entering) {
                wx.stopPullDownRefresh();
                return;
            }
            this.setData({ preview: null, errorText: '', tipText: '' });
            this.startAutoEnter().then(
                () => wx.stopPullDownRefresh(),
                () => wx.stopPullDownRefresh()
            );
            return;
        }
        this.lookup(true);
    },

    /* ---------------- 点开即进 ---------------- */

    startAutoEnter() {
        if (!this.data.code || this.data.entering) return Promise.resolve();
        this.setData({
            entering: true,
            enterTip: '正在进入题库…',
            authState: 'checking',
            errorText: '',
            preview: null,
            tipText: '',
        });
        return this.ensureShareAuth()
            .then(() => this.autoResolve(this.data.code))
            .catch(() => this.showSignedOut());
    },

    ensureShareAuth() {
        // 已有凭证时只做会话校验，绝不静默换成微信账号：
        // 否则用网站账号登录的老用户可能被顶成一个新 openid 账号，丢失原有题库权限。
        if (api.getToken()) {
            return getApp()
                .ensureSession()
                .then((user) => {
                    if (!user) return Promise.reject({ message: '会话校验失败' });
                    return this.markSignedIn(user);
                })
                .catch(() => Promise.reject({ message: '会话校验失败' }));
        }
        // 无凭证（新用户 / 被邀请的好友）：静默 wx.login 一次，失败立即降级登录面板。
        // silentLoginTried 防止 onShow 反复触发时重复建号。
        if (this.silentLoginTried) return Promise.reject({ message: '等待手动登录' });
        this.silentLoginTried = true;
        return api
            .bootstrapStatus()
            .then((res) => {
                if (!res || !res.wechatLoginEnabled) {
                    return Promise.reject({ message: '微信登录未开通' });
                }
                return service.wechatLogin();
            })
            .then((cred) => {
                if (!cred || !cred.user || !api.getToken()) {
                    return Promise.reject({ message: '微信登录失败' });
                }
                return this.markSignedIn(cred.user);
            })
            .catch(() => Promise.reject({ message: '微信登录失败' }));
    },

    markSignedIn(rawUser) {
        const user = auth.normalizeUser(rawUser);
        getApp().globalData.user = user;
        this.setData({ authState: 'signed-in', user: user });
        return user;
    },

    autoResolve(code) {
        this.setData({ enterTip: '正在打开题库…' });
        return service
            .fetchSharedBank(code)
            .then((res) => {
                const bank = res && res.bank;
                if (!bank || !bank.id) {
                    return Promise.reject({ message: '未找到该分享码对应的题库' });
                }
                if (bank.requiresPassword && !bank.alreadyAccessible) {
                    // 唯一保留的交互：口令只在本地输入
                    this.setData({
                        entering: false,
                        preview: bank,
                        requiresPassword: true,
                        tipText: '该题库需要访问口令，输入后自动进入。',
                        enterTip: '',
                    });
                    return null;
                }
                if (bank.alreadyAccessible) {
                    return this.finishEnter(bank.id);
                }
                // join 后端是 ON CONFLICT DO NOTHING，重复调用安全
                return this.joinAndEnter(code, '');
            })
            .catch((err) => this.showFailure(err));
    },

    joinAndEnter(code, password) {
        return service.joinSharedBank(code, password).then((res) => {
            const id = res && res.bankId;
            if (!id) return Promise.reject({ message: '加入失败，请重试' });
            return this.finishEnter(id);
        });
    },

    finishEnter(id) {
        this.setData({ entering: false });
        wx.redirectTo({ url: '/pages/bank-detail/bank-detail?id=' + id });
        return Promise.resolve();
    },

    showSignedOut() {
        this.setData({
            entering: false,
            authState: 'signed-out',
            authError: '',
            preview: null,
            errorText: '',
            tipText: '',
            enterTip: '',
        });
    },

    showFailure(err) {
        this.setData({
            entering: false,
            preview: null,
            requiresPassword: false,
            errorText: (err && err.message) || '进入题库失败，请检查分享码',
            tipText: '',
            enterTip: '',
        });
    },

    /* ---------------- 手动输入码（保留） ---------------- */

    lookup(rawFromPull) {
        // bindconfirm 会把 event 对象传进来，只有显式 true 才是下拉刷新
        const fromPull = rawFromPull === true;
        const code = String(this.data.code || '').trim();
        if (!code) {
            if (fromPull) wx.stopPullDownRefresh();
            this.setData({ errorText: '请输入题库分享码' });
            return;
        }
        if (!fromPull) {
            this.setData({ loading: true, errorText: '', preview: null, tipText: '' });
        } else {
            this.setData({ errorText: '' });
        }
        service
            .fetchSharedBank(code)
            .then((res) => {
                const bank = res && res.bank;
                if (!bank) {
                    this.setData({ loading: false, errorText: '未找到该分享码对应的题库' });
                    return;
                }
                this.setData({
                    loading: false,
                    preview: bank,
                    requiresPassword: !!bank.requiresPassword && !bank.alreadyAccessible,
                    tipText: bank.alreadyAccessible ? '你已有权限访问该题库，可直接打开。' : '',
                });
            })
            .catch((err) => {
                this.setData({ loading: false, errorText: (err && err.message) || '查询失败，请检查分享码' });
            })
            .then(() => {
                if (fromPull) wx.stopPullDownRefresh();
            });
    },

    join() {
        if (!this.data.preview) return;
        if (this.data.requiresPassword && !this.data.password) {
            this.setData({ errorText: '请输入私密访问口令' });
            return;
        }
        this.setData({ joining: true, errorText: '', entering: true, enterTip: '正在进入题库…' });
        this.joinAndEnter(this.data.code, this.data.password).catch((err) => {
            this.setData({
                joining: false,
                entering: false,
                errorText: (err && err.message) || '加入失败，请重试',
                enterTip: '',
            });
        });
    },

    openBank() {
        if (!this.data.preview) return;
        wx.redirectTo({ url: '/pages/bank-detail/bank-detail?id=' + this.data.preview.id });
    },

    goBack() {
        const pages = typeof getCurrentPages === 'function' ? getCurrentPages() : [];
        if (pages.length > 1) {
            wx.navigateBack({ delta: 1 });
            return;
        }
        wx.switchTab({ url: '/pages/index/index' });
    },
});
