Component({
    properties: {
        segments: {
            type: Array,
            value: [],
        },
        variant: {
            type: String,
            value: 'default',
        },
    },
    data: {
        copiedIndex: -1,
    },
    lifetimes: {
        detached() {
            if (this._copyTimer) {
                clearTimeout(this._copyTimer);
                this._copyTimer = null;
            }
        },
    },
    methods: {
        noop() {},
        copyCodeBlock(e) {
            const ds = (e && e.currentTarget && e.currentTarget.dataset) || {};
            const code = ds.code || '';
            const idx = typeof ds.index === 'number' ? ds.index : -1;
            if (!code) return;
            wx.setClipboardData({
                data: code,
                success: () => {
                    if (this._copyTimer) clearTimeout(this._copyTimer);
                    this.setData({ copiedIndex: idx });
                    this._copyTimer = setTimeout(() => {
                        this.setData({ copiedIndex: -1 });
                    }, 1600);
                    wx.showToast({ title: '已复制代码', icon: 'success' });
                },
            });
        },
    },
});
