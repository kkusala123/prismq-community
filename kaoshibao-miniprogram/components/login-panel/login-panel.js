// 账号密码登录组件：登录 / 注册 / 邮箱找回密码。后端地址固定在 utils/config.js。
// 注册入口受服务端 /api/auth/bootstrap-status 的 allowRegistration 与 requireEmailVerificationOnRegister 控制。
const api = require('../../utils/api');
const service = require('../../utils/service');

Component({
    data: {
        mode: 'login',
        account: '',
        password: '',
        username: '',
        email: '',
        emailCode: '',
        nickname: '',
        submitting: false,
        sendingCode: false,
        cooldownSec: 0,
        wechatLoading: false,
        wechatEnabled: false,
        emailEnabled: false,
        requireEmailVerification: false,
        error: '',
        tip: '',
        needsSetup: false,
        allowRegistration: true,
    },

    lifetimes: {
        attached() {
            this.checkBootstrap();
        },
        detached() {
            this.clearCooldownTimer();
        },
    },

    methods: {
        clearCooldownTimer() {
            if (this.cooldownTimer) {
                clearInterval(this.cooldownTimer);
                this.cooldownTimer = null;
            }
        },

        startCooldown(seconds) {
            this.clearCooldownTimer();
            let remain = Math.max(1, Number(seconds) || 60);
            this.setData({ cooldownSec: remain });
            this.cooldownTimer = setInterval(() => {
                remain -= 1;
                if (remain <= 0) {
                    this.clearCooldownTimer();
                    this.setData({ cooldownSec: 0 });
                } else {
                    this.setData({ cooldownSec: remain });
                }
            }, 1000);
        },

        onAccountInput(event) {
            this.setData({ account: event.detail.value, error: '' });
        },

        onPasswordInput(event) {
            this.setData({ password: event.detail.value, error: '' });
        },

        onUsernameInput(event) {
            this.setData({ username: event.detail.value, error: '' });
        },

        onEmailInput(event) {
            this.setData({ email: event.detail.value, error: '' });
        },

        onEmailCodeInput(event) {
            const digits = String(event.detail.value || '').replace(/\D/g, '').slice(0, 6);
            this.setData({ emailCode: digits, error: '' });
        },

        onNicknameInput(event) {
            this.setData({ nickname: event.detail.value, error: '' });
        },

        switchMode(event) {
            const mode = event.currentTarget.dataset.mode;
            if (mode === 'register' && !this.data.allowRegistration) {
                this.setData({ error: '当前服务器已关闭自助注册，请联系管理员开通账号' });
                return;
            }
            const nextData = { mode: mode, error: '', tip: '' };
            if (mode === 'reset' && this.data.account.indexOf('@') > 0 && !this.data.email) {
                nextData.email = this.data.account.trim();
            }
            if (mode === 'reset') {
                nextData.password = '';
                nextData.emailCode = '';
            }
            this.setData(nextData);
        },

        checkBootstrap() {
            api.bootstrapStatus()
                .then((res) => {
                    this.setData({
                        needsSetup: !!(res && res.needsSetup),
                        allowRegistration: res ? res.allowRegistration !== false : true,
                        wechatEnabled: !!(res && res.wechatLoginEnabled),
                        emailEnabled: !!(res && res.emailEnabled),
                        requireEmailVerification: !!(res && res.requireEmailVerificationOnRegister),
                    });
                    if (res && res.allowRegistration === false && this.data.mode === 'register') {
                        this.setData({ mode: 'login' });
                    }
                })
                .catch(() => {
                    this.setData({
                        needsSetup: false,
                        allowRegistration: true,
                        wechatEnabled: false,
                        emailEnabled: false,
                        requireEmailVerification: false,
                    });
                });
        },

        sendEmailCode() {
            if (this.data.sendingCode || this.data.cooldownSec > 0) return;
            const cleanEmail = String(this.data.email || '').trim();
            if (!cleanEmail || cleanEmail.indexOf('@') < 0) {
                this.setData({ error: '请先输入有效的邮箱地址' });
                return;
            }
            const purpose = this.data.mode === 'reset' ? 'reset_password' : 'register';
            this.setData({ sendingCode: true, error: '', tip: '' });
            service
                .sendEmailCode(cleanEmail, purpose)
                .then((res) => {
                    this.setData({
                        sendingCode: false,
                        tip: '验证码已发送至 ' + cleanEmail + '，' + (res.expiresInMinutes || 10) + ' 分钟内有效',
                    });
                    this.startCooldown((res && res.cooldownSeconds) || 60);
                })
                .catch((err) => {
                    this.setData({
                        sendingCode: false,
                        error: (err && err.message) || '发送验证码失败',
                    });
                });
        },

        onWechatLogin() {
            if (this.data.submitting || this.data.wechatLoading) return;
            if (!this.data.wechatEnabled) {
                this.setData({ error: '当前服务器尚未开通微信登录，请使用网站账号' });
                return;
            }
            this.setData({ submitting: true, wechatLoading: true, error: '', tip: '' });
            service
                .wechatLogin()
                .then(() => {
                    this.setData({ submitting: false, wechatLoading: false });
                    this.triggerEvent('signedin');
                })
                .catch((err) => {
                    this.setData({
                        submitting: false,
                        wechatLoading: false,
                        error: (err && err.message) || '微信登录失败，请重试',
                    });
                });
        },

        validate() {
            if (this.data.mode === 'login') {
                if (!this.data.account) return '请输入用户名或邮箱';
                if (!this.data.password) return '请输入密码';
                return '';
            }
            if (this.data.mode === 'reset') {
                if (!this.data.email || this.data.email.indexOf('@') < 0) return '请输入有效的注册邮箱';
                if (this.data.emailCode.length !== 6) return '请输入 6 位邮箱验证码';
                if (this.data.password.length < 6) return '新密码长度不能少于 6 位';
                return '';
            }
            if (!/^[a-zA-Z0-9_-]{3,32}$/.test(this.data.username.trim())) {
                return '用户名需为 3~32 位字母、数字、下划线或短横线';
            }
            const cleanEmail = this.data.email.trim();
            if (cleanEmail && cleanEmail.indexOf('@') < 0) return '若填写邮箱，请输入有效格式';
            if (this.data.requireEmailVerification && (!cleanEmail || this.data.emailCode.length !== 6)) {
                return '当前策略需填写邮箱与 6 位邮箱验证码';
            }
            if (this.data.password.length < 6) return '密码长度不能少于 6 位';
            return '';
        },

        submit() {
            if (this.data.submitting) return;
            if (this.data.mode === 'register' && !this.data.allowRegistration) {
                this.setData({ error: '当前服务器已关闭自助注册，请联系管理员开通账号' });
                return;
            }
            const invalid = this.validate();
            if (invalid) {
                this.setData({ error: invalid });
                return;
            }

            this.setData({ submitting: true, error: '', tip: '' });
            if (this.data.mode === 'reset') {
                const targetEmail = this.data.email.trim();
                service
                    .resetPassword(targetEmail, this.data.emailCode, this.data.password)
                    .then(() => {
                        this.setData({
                            submitting: false,
                            mode: 'login',
                            account: targetEmail,
                            password: '',
                            emailCode: '',
                            tip: '密码已重置，请使用新密码登录',
                        });
                    })
                    .catch((err) => {
                        this.setData({
                            submitting: false,
                            error: (err && err.message) || '重置密码失败，请重试',
                        });
                    });
                return;
            }

            const task =
                this.data.mode === 'register'
                    ? service.register({
                          username: this.data.username.trim(),
                          email: this.data.email.trim(),
                          password: this.data.password,
                          nickname: this.data.nickname.trim(),
                          emailCode: this.data.emailCode.trim(),
                      })
                    : service.login(this.data.account.trim(), this.data.password);

            task.then(() => {
                this.setData({ submitting: false, password: '', emailCode: '' });
                this.triggerEvent('signedin');
            }).catch((err) => {
                this.setData({ submitting: false, error: (err && err.message) || '操作失败，请重试' });
            });
        },
    },
});
