/** 面板文案（唯一事实源）。 */

export const TEXT = {
  /* --- 顶部导航 --- */
  tabs: {
    play: '播放',
    pool: '账号',
    enhance: '增强',
    settings: '设置'
  },

  /* --- 实时状态 --- */
  liveTitle: '当前播放',
  live: {
    idle: '待播放',
    cache: '缓存',
    live: '实时',
    resolution: '分辨率',
    codec: '编码',
    bitrate: '码率',
    audio: '音轨',
    cdn: '节点',
    options: '可选',
    endpoint: '来源',
    officialCdn: '官源 CDN',
    pcdn: 'PCDN',
    maxAvailable: (q) => `可切 ${q}`,
    reloadBanner: '设置已更新，重载播放流生效',
    reloadNow: '立即重载'
  },

  /* --- 当前播放流导出 --- */
  streamExport: {
    summary: '导出流与素材',
    empty: '播放或切换清晰度后显示可用音视频流',
    videoLabel: '视频流',
    audioLabel: '音频流',
    copyVideo: '复制视频',
    copyAudio: '复制音频',
    copyFfmpeg: 'FFmpeg',
    copyAria2: '复制 Aria2',
    copied: '已复制到剪贴板',
    copyFailed: '复制失败，请检查剪贴板权限',
    unavailable: '当前暂无可用流地址',
    dashOnlyHint: 'DASH 为音视频分离流，合并播放需 FFmpeg',
    assetsLabel: '快捷素材',
    openCover: '高清封面',
    screenshot: '原帧截图',
    exportSub: '导出字幕',
    copyCleanUrl: '干净链接',
    coverOpened: '已打开原图封面并复制链接',
    coverUnavailable: '当前页面未找到封面图',
    shotDone: (w, h) => `已保存原帧截图 ${w}×${h}`,
    shotUnavailable: '未找到正在播放的视频画面',
    shotFailed: '截图失败（当前画面受跨域限制）',
    subLoading: '正在获取字幕…',
    subDone: (lan, n) => `已导出 ${lan} 字幕（${n} 条）`,
    subEmpty: '当前视频暂无可导出的 CC / AI 字幕',
    subNoVideo: '当前页面未识别到视频信息',
    subFailed: '获取字幕失败，请稍后重试',
    cleanUrlCopied: '已复制无追踪参数链接'
  },

  /* --- 取流策略 --- */
  strategyTitle: '取流策略',
  scope: {
    label: '借用范围',
    tip: '按场景控制是否借用大会员；直播仅在「全部」模式下借用',
    presets: {
      all: '全部',
      ogv: '仅番剧',
      video: '仅视频'
    }
  },
  quality: {
    title: '画质请求',
    video: '画质上限',
    live: '直播画质',
    brief: '向上请求，实际画质取决于借用号权益'
  },
  codec: {
    label: '编码偏好',
    presets: {
      auto: '默认',
      av1: 'AV1',
      hevc: 'HEVC',
      avc: 'AVC'
    },
    titles: {
      auto: '沿用 B 站官方返回的原始排布顺序',
      av1: '优先 AV1 编码（画质好、效率高）',
      hevc: '优先 HEVC 编码（主流硬解、发热低）',
      avc: '兼容 AVC 编码（H.264，兼容性高）'
    }
  },
  audio: {
    label: '音频策略',
    tip: '部分无杜比解码设备可选「避杜比」防止无声',
    presets: {
      hi: '高码率',
      auto: '默认',
      nodolby: '避杜比'
    }
  },
  cdn: {
    label: '官源 CDN',
    tip: '优选官源 UPOS 镜像并将 PCDN 降权到末尾',
    presets: {
      off: '关',
      auto: '自动',
      ali: '阿里',
      cos: '腾讯',
      hw: '华为'
    }
  },

  /* --- 轻量增强 --- */
  enhance: {
    playerTitle: '播放器增强',
    cleanTitle: '页面与链接净化',
    layoutLabel: '默认布局',
    layoutTip: '进入视频或番剧页时自动切换一次，手动退出后不会强行切回',
    layouts: {
      off: '关',
      wide: '宽屏',
      web: '网页全屏'
    },
    autoNextLabel: '自动连播',
    autoNextTip: '仅连播分P：末P自动停、不跳推荐；播完暂停：全部播完即停（与播放器设置双向同步）',
    autoNextModes: {
      default: '默认',
      list: '仅连播分P',
      off: '播完暂停'
    },
    volumeBalanceLabel: '音量均衡',
    volumeBalanceTip: '与播放器「更多播放设置 → 音量均衡」双向同步；关闭可避免自动切 P 后音量变小发闷',
    volumeBalanceModes: {
      default: '默认',
      off: '关',
      on: '开'
    },
    rememberSpeed: '记忆与扩展倍速',
    rememberSpeedTip: '记住播放倍速并扩展 2.5x / 3.0x / 4.0x 菜单档位',
    hotkeys: '快捷键与截图',
    hotkeysTip: '帧步进 , / . · 调速 [ / ] / \\ · 原帧截图 Shift+S',
    noMini: '禁用滚动小窗',
    noMiniTip: '向下滚动看评论时不再弹出右下角悬浮小窗',
    skipCharge: '跳过充电鸣谢',
    skipChargeTip: '片尾出现充电鸣谢时自动点击跳过',
    cleanLive: '直播间清爽',
    cleanLiveTip: '隐藏礼物栏、PK 条、进场特效与活动挂件（自动穿透 /blanc/ 框架）',
    cleanVideo: '去广告与横幅',
    cleanVideoTip: '隐藏反插件检测横幅、首页/视频/动态/搜索页推广广告与播放器互动弹窗',
    showIpLocation: '评论 IP 属地',
    showIpLocationTip: '在视频、番剧、动态与专栏评论及楼中楼旁显示 IP 属地（零额外请求）',
    feedLabel: '首页推荐',
    feedTip: '切换首页推荐流算法：匿名去茧房不携带登录态，打破信息茧房',
    feedModes: {
      off: '默认',
      anon: '匿名去茧房'
    },
    cleanUrl: '链接净化',
    cleanUrlTip: '自动清理地址栏中的 spm_id_from / vd_source 等追踪参数',
    hint: '全部默认关闭，按页面按需生效；关闭时不注入样式、不挂监听。',
    hud: {
      speed: (r) => `倍速 ${r}x`,
      frameBack: '◀ -1 帧',
      frameNext: '▶ +1 帧',
      shot: (w, h) => `已截图 ${w}×${h}`
    }
  },

  /* --- 区域 --- */
  region: {
    title: '区域形态',
    label: '地区渲染',
    brief: '仅改前端区域展示；服务端按 IP 授权需配合代理分流。'
  },

  /* --- 账号池 --- */
  pool: {
    title: '账号池',
    emptyHint: '池子为空，扫码或粘贴 Cookie 即可开始',
    addToggle: '+ 添加',
    addClose: '收起',
    dueDays: (d) => `剩 ${d} 天`,
    dueSoon: (d) => `仅剩 ${d} 天到期`,
    dueExpired: '会员已到期',
    borrowOther: '主号非会员，已借用 ',
    manualBorrow: '已锁定手动借用源',
    inPoolTip: '浏览器当前登录：',
    autoImportTip: '浏览器当前登录：',
    notInPoolTip: '当前登录号不在池中且读不到 Cookie，请点「+ 添加」粘贴或扫码。',
    notLoggedInTip: '浏览器未登录，点下方卡片「登录到此号」即可登录。',
    labels: {
      current: '登录中',
      currentMismatch: '记录为当前',
      borrowed: '借用中',
      vip: '大会员',
      plain: '非会员',
      unknown: '未探测',
      invalid: '凭据失效'
    },
    actions: {
      switchTo: '切到此号',
      loginToBrowser: '登录到此号',
      useAsBorrow: '用它借用',
      autoBorrow: '恢复自动',
      autoImport: '一键加入池子',
      recheck: '重探',
      recheckAll: '全部重探',
      rename: '改名',
      renameAsk: '给这个账号起个名字',
      remove: '移除'
    },
    confirms: {
      switch: '把浏览器登录态切成这个号？弹幕、评论、投币之后都记在这个号名下。',
      switchDrifted:
        '当前登录账号的浏览器凭据已由 B 站自动轮换，但脚本管理器未授予 HttpOnly 读权限，账号池里仍是旧凭据。直接切走可能导致当前会话丢失，建议先重新扫码或粘贴更新后再切换。仍要继续切换吗？',
      loginToBrowser: '将此账号的 Cookie 写入浏览器并登录？弹幕、评论、投币之后都记在这个号名下。',
      remove: '把这个账号从池中移除？浏览器当前登录不会被改变。'
    },
    /** 池内无可用账号时的兜底文案 */
    emptyBorrow: '账号池为空，且没有旧的单账号设置',
    borrowNoSessdata: '（借用源缺少 SESSDATA）',
    borrowFromMember: '当前账号非会员',
    borrowNoMember: '池内没有大会员账号',
    borrowUnprobed: '会员状态未探测',
    borrowEmpty: '账号池为空',
    borrowLockedNoVip: '已锁定的借用源不是大会员，借用不会有效果',
    borrowLockedInvalid: '已锁定的借用源凭据已失效，请重探或恢复自动',
    states: {
      switching: '正在改写浏览器 Cookie…',
      switched: '已切换，页面即将刷新',
      switchSelf: '已经是这个号了',
      switchUnsupported: '当前管理器不支持写入 Cookie，只能改借用来源',
      switchFailed: '切换失败',
      switchDeleted: '已清掉旧号残留字段',
      switchPartial: '部分字段写入失败，切号可能不完整',
      borrowSet: '已改用它借用权益',
      importing: '正在导入当前登录的账号…',
      imported: '已加入账号池',
      importNeedCopy: '本浏览器读不到登录 Cookie，请从 DevTools 复制后手动添加',
      borrowAuto: '已恢复自动挑选',
      removed: '已从池中移除',
      stale: '待刷新(超24h)',
      staleTip: '本地超过24小时未核验大会员状态，不代表Cookie失效。点击右侧重探即可联网刷新。',
      invalidTip: '接口返回账号未登录或大会员被吊销(code=-101/-10403)。请点击重探或重新扫码录入。',
      autoBorrowTip: '解除手动锁定，恢复为系统自动挑选借用来源',
      recheckTip: '联网核验该账号的昵称、头像与大会员状态',
      recheckAllTip: '依次核验池内全部账号的会员状态',
      browserMismatch: '池内记录与浏览器实际登录不一致，切号或加入池子后自动对齐。',
      credDrifted:
        '检测到当前登录账号凭据已由 B 站自动轮换，但管理器无法读取 HttpOnly SESSDATA；切号前建议重新扫码或粘贴更新，以免旧凭据失效。',
      rechecking: '重新探测中…',
      recheckingAll: '正在批量重探…',
      recheckAllDone: '全部重探完成：',
      recheckDrifted: '（浏览器已轮换，本次仅测池内旧凭据，请粘贴或扫码更新）',
      recheckAllDrifted: '（有账号浏览器已轮换且无法读取 HttpOnly，建议手动更新）',
      renamed: '已改名'
    }
  },

  /* --- B 账号 --- */
  account: {
    title: '添加账号',
    placeholder: '粘贴 DevTools Cookie / JSON，或直接扫码',
    hint: '只存 4 个身份字段，不外发、不改设备指纹。',
    empty: '未设置',
    actions: {
      qr: '扫码添加',
      save: '保存并验证',
      test: '仅验证',
      clear: '清空',
      paste: '粘贴'
    },
    states: {
      parseFail: '没解析出 Cookie，请确认复制的是完整的 Cookies 内容',
      noSessdata: '缺少 SESSDATA，无法登录',
      empty: '请先粘贴 Cookie',
      ready: '已解析，点「保存并验证」确认身份',
      complete: '字段完整',
      verifying: '正在验证…',
      cleared: '已清空输入',
      clipboardDenied: '浏览器拒绝读取剪贴板，请手动 Ctrl+V',
      clipboardEmpty: '剪贴板是空的',
      copiedLog: '日志已复制',
      copyFailed: '复制失败，请到控制台查看',
      savedNote: '已加入账号池',
      savedNotLoggedIn: '已加入账号池，点卡片「登录到此号」可登录',
      savedTwice: '该账号已在池中，已更新'
    },

    parsed: (format, n) => `识别为${format} · ${n} 项`,
    missing: '未找到 SESSDATA',

    presets: {
      essential: '仅账号字段',
      all: '连设备字段一起存'
    },
    presetsHint: '设备字段对接口无影响，切号时不会改动它们'
  },

  /* --- 扫码登录 --- */
  qr: {
    btn: '扫码添加',
    title: '扫码添加入池',
    loading: '正在生成二维码…',
    hint: '请使用哔哩哔哩手机客户端扫码',
    refresh: '点击刷新',
    cancel: '收起',
    expired: '二维码已失效，点击刷新',
    expiredBox: '二维码已失效\n点击重新生成',
    scanned: '已扫码，请在手机端确认登录',
    confirmed: '扫码成功！正在添加入池…',
    successToast: '扫码添加成功！已同步为当前登录态',
    switchWarnToast: '已入池，但未能自动切号：',
    failedToast: '扫码添加失败：'
  },

  /* --- 开关 --- */
  switches: {
    title: '行为开关',
    borrow: '权益借用',
    borrowShort: '借用',
    ui: '界面伪装',
    prefetch: '首屏预取',
    preferCdn: '官源 CDN',
    preferCdnTip: '优先使用官源 UPOS 节点，将 PCDN 降权到备选末尾',
    softLogout: '软登出保活',
    quickSwitch: '切号免确认',
    quickSwitchTip: '点击托盘或卡片账号直接切换，不再弹出确认框',
    debug: '调试日志',
    on: '开',
    off: '关',
    enabled: '启用',
    disabled: '停用'
  },

  /* --- 加密备份 --- */
  backup: {
    title: '加密备份与迁移',
    hint: '本地 AES-GCM 口令加密，用于跨设备迁移。',
    exportBtn: '导出加密备份',
    importBtn: '导入文件',
    importPasteBtn: '粘贴导入',
    pwdPromptExport: '请设置备份加密口令（至少 4 位，用于跨设备导入解密）：',
    pwdPromptImport: '请输入该备份的解密口令：',
    importPasteAsk: '请粘贴加密备份 JSON 内容：',
    importReadFail: '读取备份文件失败',
    importApplySettings: '是否同时恢复备份中的画质/编码/开关等偏好设置？',
    exportedOk: '加密备份已复制到剪贴板并触发下载',
    exportedDownloaded: '加密备份已下载为 JSON 文件',
    importedOk: '备份导入成功：',
    failed: '备份操作失败：',
    emptyPool: '账号池为空，暂无可导出的账号'
  },

  /* --- 使用说明 --- */
  usage: {
    title: '使用说明',
    body: [
      '· 切号：改写浏览器 Cookie，互动归属目标号。',
      '· 借用：只借大会员取播放流，主号互动不变。',
      '· 快捷键：Alt+Shift+B 开关面板；Esc 收起。'
    ].join('\n')
  },

  /* --- 启动期的一次性提示 --- */
  startup: {
    hookFailed: '钩子注入失败（documentElement 迟迟不可用）',
    noMixinKey: '未能获取 wbi 密钥，画质参数将不会升级，可在设置页诊断区点「重测通道」重试。',
    poolEmpty: '账号池是空的，点左下角圆点打开面板添加账号。',
    cookieProblem: '账号 Cookie 有问题：',
    autoBorrow: '当前登录号没有大会员，已自动改用',
    autoBorrowTail: '的权益取播放地址。',
    autoReload: '首屏账号数据晚到，已自动刷新一次以接管播放。',
    autoProbeBegin: '正在后台核验账号身份（{n} 个）…',
    autoProbeDone: '后台核验完成：恢复 {n} 个，失败 {m} 个',
    autoProbeError: '后台核验异常：',
    activeSynced: '已按浏览器实际登录同步当前身份：',
    activeSyncedInPool: '（在池中）',
    credsSynced: '已自动同步浏览器刷新后的登录凭据至账号池：'
  },

  /* --- 菜单命令与通知 --- */
  menu: {
    open: '⚙️ 打开面板',
    toggle: '🔀 启用 / 停用权益借用',
    nextVip: '👥 切到下一个大会员号',
    autoBorrow: '🧲 恢复自动借用',
    quality: '🎚 切换画质请求档位',
    region: '🌏 切换区域形态',
    recheck: '🧪 重探账号身份',
    import: '🧽 从剪贴板导入账号',
    debug: '🐛 调试日志开关'
  },

  notify: {
    enabled: '已启用（刷新视频页生效）',
    disabled: '已停用（刷新视频页生效）',
    autoBorrowOk: '已恢复自动挑选借用来源',
    autoBorrowFail: '恢复失败：',
    quality: '画质档位 → ',
    qualityName: { max: '自动最高', uhd: '4K', hd60: '1080P60', hd: '1080P' },
    region: '区域形态 → ',
    regionTail: '（刷新页面生效）',
    debug: '调试日志：',
    on: '开',
    off: '关',
    clipboardDenied: '无法读取剪贴板，请打开面板手动粘贴',
    clipboardEmpty: '剪贴板是空的',
    importFail: '导入未成功：',
    importNoSessdata: '缺少 SESSDATA',
    added: '已加入账号池：',
    updated: '已更新池内账号：',
    vip: '大会员',
    plain: '非会员',
    recheckOk: '账号 ',
    recheckFail: '探测失败：',
    recheckMid: '（mid=',
    recheckMidEnd: '）',
    strategy: '\n发送方式 ',
    switchAlready: '已是当前身份，已重写一次 Cookie',
    switchLogged: '已切换登录态到 ',
    fieldFail: '写入失败：',
    fieldsFailed: '部分字段写入失败：',
    noSessdataWrite: '该账号没有 SESSDATA，无法设为登录态',
    noCsrfWrite: '该账号没有 bili_jct（csrf），切过去后投币/点赞/评论会失败 —— 请重新复制完整 Cookie',
    cookieApiMissing: '当前脚本管理器不支持写入 Cookie',
    partialWrite: '部分字段写入失败，切号可能不完整',
    notFound: '账号不存在',
    nextVipOnly: '池里只有这一个账号',
    switchDone: '已切换到 ',
    reloadSoon: '，页面即将刷新',
    switchFail: '切换失败：',
    switchUnsupportedLong: '当前管理器不支持写入 Cookie，请在面板里改用「用它借用」',
    switchUnsupportedShort: '管理器不支持写入 Cookie',
    softLogoutCleaned: '软登出：已清理本地身份 Cookie',
    progressResumed: '已恢复切号前的播放进度 '
  },

  /* --- 迷你胶囊 Dock --- */
  dock: {
    quickSwitch: '快捷切号 / 借用',
    noOther: '无其他账号',
    switching: '正在切号…',
    currentBadge: '当前',
    vipBadge: '大会员',
    borrowedBadge: '借用中',
    quickBorrowBtn: '借',
    quickBorrowTip: '不切登录号，仅切换借用源',
    hoverTip: '悬停快捷切号 · Alt+Shift+B 开关面板',
    toggleBorrow: '借用'
  },

  /* --- 诊断 --- */
  diag: {
    title: '运行诊断',
    ok: '成功',
    fallback: '回退',
    cacheHit: '缓存',
    coalesced: '合并',
    retrying: '重新探测中…',
    selfCheck: '钩子',
    selfOk: '钩子正常 · 命中 {n}',
    selfNoIntercept: '已连接 · 待命中',
    selfPlayinfoOff: '已命中 {n} · playinfo 可读',
    selfPlayinfoNotNeeded: '已停用 · 命中 {n}',
    selfNoBorrow: '已连接 · 借用关闭',
    selfNoPlayinfo: 'playinfo 未挂上',
    selfDead: '钩子未连接',
    selfHookForward: '\n钩子转交（不含预热）：{n}',
    selfCheckTip: '检查钩子注入、请求接管与 __playinfo__ 隐藏状态。',
    actions: {
      copyLog: '复制日志',
      clearCache: '清缓存',
      reprobe: '重测通道',
      debugOn: '调试 开',
      debugOff: '调试 关'
    },
    reprobeTip: '重新测试网络发送策略并刷新签名密钥',
    debugTip: '开关控制台详细调试日志'
  },

  /* --- 状态徽标 --- */
  badge: {
    running: '点击展开',
    needSetup: '待添加账号',
    notReady: '未就绪',
    failing: '代理失败',
    invalid: '借用账号已失效',
    off: '已停用'
  }
};

/** 独立页面（cookie-helper.html）分级徽章配色 */
export const TIER_STYLE = {
  required: 'rgba(245,108,108,.18);color:#c93a3a',
  ogv: 'rgba(230,162,60,.2);color:#9a6a10',
  identity: 'rgba(0,150,136,.14);color:#00796b',
  auto: 'rgba(128,128,128,.1);color:rgba(20,22,26,.45)',
  optional: 'rgba(128,128,128,.14);color:rgba(20,22,26,.55)'
};
