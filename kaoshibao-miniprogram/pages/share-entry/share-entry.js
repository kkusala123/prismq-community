const service = require('../../utils/service');
const util = require('../../utils/util');

// 统一小程序扫码/太阳码/普通链接二维码落地入口
Page({
    data: {
        loading: true,
        code: '',
        errorText: '',
    },

    onLoad(options) {
        const opts = options || {};
        const candidates = [opts.code, opts.shareCode, opts.scene, opts.q];
        let parsed = '';
        for (let i = 0; i < candidates.length; i += 1) {
            if (candidates[i]) {
                parsed = util.extractShareCode(candidates[i]);
                if (parsed) break;
            }
        }
        this.setData({ code: parsed });
        this.dispatchShare(parsed);
    },

    onPullDownRefresh() {
        this.dispatchShare(this.data.code, true);
    },

    dispatchShare(rawCode, fromPull) {
        const code = util.extractShareCode(rawCode || this.data.code);
        if (!code) {
            if (fromPull) wx.stopPullDownRefresh();
            this.setData({
                loading: false,
                errorText: '未检测到有效分享码，请返回首页手动输入或粘贴分享文案。',
            });
            return;
        }

        if (!fromPull) {
            this.setData({ loading: true, errorText: '', code: code });
        } else {
            this.setData({ errorText: '', code: code });
        }
        service
            .resolveShareTarget(code)
            .then((res) => {
                if (!res || !res.kind) {
                    this.setData({
                        loading: false,
                        errorText: '分享链接已失效或不存在',
                    });
                    return;
                }
                const finalCode = encodeURIComponent(res.code || code);
                if (res.kind === 'bank') {
                    wx.redirectTo({
                        url: '/pages/bank-share/bank-share?code=' + finalCode,
                    });
                } else {
                    wx.redirectTo({
                        url: '/pages/exam-take/exam-take?shareCode=' + finalCode,
                    });
                }
            })
            .catch((err) => {
                this.setData({
                    loading: false,
                    errorText: (err && err.message) || '解析分享码失败，请检查网络连接或确认分享码有效',
                });
            })
            .then(() => {
                if (fromPull) wx.stopPullDownRefresh();
            });
    },

    retry() {
        this.dispatchShare(this.data.code);
    },

    goHome() {
        wx.switchTab({ url: '/pages/index/index' });
    },
});
