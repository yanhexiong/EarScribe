const english = new Map([
  ['听写间', 'EarScribe'],
  ['简体中文', 'Simplified Chinese'],
  ['中', 'ZH'],
  ['设置听写间', 'Set up EarScribe'],
  ['界面语言', 'Interface language'],
  ['最小化窗口', 'Minimize window'],
  ['最大化窗口', 'Maximize window'],
  ['还原窗口', 'Restore window'],
  ['关闭窗口', 'Close window'],
  [
    '选择学习数据与扩展的存放位置，并决定是否安装本地插件。',
    'Choose where to keep study data and extensions, and which local plugins to install.',
  ],
  ['存储位置', 'Storage locations'],
  ['项目与学习数据位置', 'Projects and study data'],
  ['存放数据库、材料、学习记录与备份。', 'Stores your database, materials, progress, and backups.'],
  ['扩展组件与本地模型位置', 'Extensions and local models'],
  [
    '模型可占数 GB，建议选择空间充足的非系统盘。',
    'Models can take several GB. Choose a drive with space, preferably away from the system drive.',
  ],
  ['选择文件夹…', 'Choose folder…'],
  ['恢复默认', 'Restore default'],
  ['正在检查文件夹…', 'Checking the folder…'],
  [
    '检测到已有听写间学习数据。将载入并保留原有学习记录与设置。',
    'Existing study data found. Your progress and settings will be kept.',
  ],
  ['将在此位置创建新的听写间数据空间。', 'A new study space will be created here.'],
  ['检测到已有扩展组件，将继续使用。', 'Existing extensions found. They can be reused.'],
  ['新下载的扩展与模型将存放在这里。', 'New extensions and models will be saved here.'],
  ['启动环境已指定扩展目录。', 'The launch environment sets the extensions folder.'],
  ['无法检查所选文件夹。', 'The selected folder could not be checked.'],
  ['自定义初始偏好', 'Customize initial preferences'],
  ['初始偏好与进入方式', 'Initial preferences and start page'],
  ['挖空 {0}', '{0} blanks'],
  ['每批 {0} 项', '{0} per review batch'],
  ['自动保存草稿', 'Autosave drafts on'],
  ['草稿自动保存已关闭', 'Autosave drafts off'],
  ['默认播放倍速', 'Playback speed'],
  ['默认挖空比例', 'Cloze ratio'],
  ['每次复习组大小', 'Review batch size'],
  ['1.0×（推荐）', '1.0× (recommended)'],
  ['15% 轻松', '15% Easy'],
  ['25% 标准（推荐）', '25% Standard (recommended)'],
  ['40% 挑战', '40% Challenge'],
  ['10 项', '10 items'],
  ['20 项（推荐）', '20 items (recommended)'],
  ['30 项', '30 items'],
  ['自动保存听写草稿', 'Autosave dictation drafts'],
  ['可选插件与扩展', 'Optional plugins & extensions'],
  ['硬件与部署建议', 'Hardware and deployment recommendations'],
  ['随首次启动安装的运行环境', 'Runtimes to install after setup'],
  ['正在检测硬件…', 'Detecting hardware…'],
  ['硬件信息暂不可用。', 'Hardware information is unavailable.'],
  ['推荐环境', 'Recommended runtimes'],
  ['推荐模型', 'Recommended models'],
  [
    '可选 · 国内镜像优先 · 导入和转码音视频',
    'Optional · China mirror first · Import and convert media',
  ],
  [
    '可现在勾选由后台自动安装，也可先跳过，之后随时在「设置 → 本地扩展与模型」或「设置 → 设置向导」中再决定。',
    'Selected plugins install in the background after launch. You can also decide later under Settings → Extensions and local models or Settings → Setup wizard.',
  ],
  ['媒体处理工具（FFmpeg / FFprobe）', 'Media tools (FFmpeg / FFprobe)'],
  ['可选 · 约 110 MB · 导入和转码音视频', 'Optional · ~110 MB · Import and convert media'],
  ['已检测到系统 FFmpeg 和 FFprobe，可直接使用', 'System FFmpeg and FFprobe are ready to use'],
  ['本地语音与字幕推理环境', 'Local speech and subtitle runtime'],
  [
    '可选 · 约数百 MB · 离线转写、强制对齐与字幕 OCR',
    'Optional · ~450 MB · Offline transcription, forced alignment, and subtitle OCR',
  ],
  ['进入后打开', 'Start with'],
  ['听写间首页（推荐）', 'EarScribe home (recommended)'],
  ['AI 与文档服务', 'AI and document services'],
  ['扩展组件与本地模型', 'Extensions and local models'],
  ['从备份 ZIP 恢复', 'Restore from a ZIP backup'],
  ['完成初始化并启动听写间', 'Finish setup and open EarScribe'],
  ['应用设置并重新启动', 'Apply settings and restart'],
  ['跳过，使用默认设置直接开始', 'Skip and use defaults'],
  ['返回设置', 'Back to Settings'],
  ['当前无法返回设置。', 'Settings cannot be reopened right now.'],
  ['正在启动本地服务…', 'Starting the local service…'],
  ['正在初始化并启动本地服务…', 'Saving setup and starting the local service…'],
  ['正在重启本地服务…', 'Restarting the local service…'],
  ['重试', 'Retry'],
  ['返回修改设置', 'Back to setup'],
  ['打开日志目录', 'Open logs folder'],
  ['无法完成此操作，请重试。', 'This action could not be completed. Try again.'],
  ['无法读取本地服务的启动状态。', 'The local service status could not be read.'],
  [
    '无法重试启动，请关闭窗口后重新打开听写间。',
    'The service could not restart. Close the window and reopen EarScribe.',
  ],
  ['无法打开日志目录。', 'The logs folder could not be opened.'],
  ['请选择一个完整的文件夹路径。', 'Choose an absolute folder path.'],
  ['请选择不含上一级目录标记的完整路径。', 'Choose a full path without parent-directory segments.'],
  ['路径包含无效的文件夹名称。', 'The path contains an invalid folder name.'],
  ['无法解析文件夹路径。', 'The folder path could not be resolved.'],
  ['所选路径指向文件，请选择文件夹。', 'Choose a folder. The selected path is a file.'],
  ['文件夹链接无效，请选择有效的目录。', 'The folder link is invalid. Choose a valid folder.'],
  ['找不到所选磁盘。', 'The selected drive could not be found.'],
  [
    '无法访问该文件夹，请检查目录权限。',
    'This folder could not be accessed. Check its permissions.',
  ],
  [
    '请选择安装目录和桌面配置目录之外的位置，避免卸载时丢失学习数据。',
    'Choose a location outside the installation and configuration folders to protect data during uninstall.',
  ],
  [
    '该目录不可写，请选择您有写入权限的文件夹。',
    'Choose a folder you have permission to write to.',
  ],
  [
    '项目与学习数据、扩展组件必须使用两个独立的文件夹。',
    'Study data and extensions must use independent folders.',
  ],
  [
    '此目录中的 listening.sqlite 不是有效的数据库文件。',
    'The listening.sqlite file in this folder is invalid.',
  ],
  ['无法读取该目录中的听写间数据库。', 'The EarScribe database in this folder could not be read.'],
  [
    '桌面配置无法读取，请重新选择数据目录。',
    'The desktop configuration could not be read. Choose the folders again.',
  ],
  ['本地服务已退出。', 'The local service stopped.'],
  ['本地服务启动超时，请查看日志后重试。', 'Startup timed out. Check the logs and try again.'],
  ['请选择有效的初始学习偏好。', 'Choose valid study preferences.'],
  ['找不到听写间窗口。', 'The EarScribe window could not be found.'],
  ['此操作仅在启动页面可用。', 'This action is only available on the startup page.'],
  ['初始化选项当前不可用。', 'Setup options are currently unavailable.'],
  ['当前无法重新打开初始化。', 'Setup cannot be reopened right now.'],
  ['文件夹名称无法识别。', 'The folder name could not be read.'],
  ['无法读取初始化选项。', 'Setup options could not be read.'],
  [
    '无法确认 Node.js 版本。请检查 Node.js 24 安装。',
    'Could not check the Node.js version. Check your Node.js 24 installation.',
  ],
  [
    '听写间需要 Node.js 24。请检查安装或 LISTENING_NODE_BIN。',
    'EarScribe requires Node.js 24. Check the installation or LISTENING_NODE_BIN.',
  ],
  [
    'LISTENING_NODE_BIN 指定的 Node.js 程序不存在。',
    'The Node.js executable specified by LISTENING_NODE_BIN is missing.',
  ],
  [
    '找不到 Node.js 24。请安装 Node.js 24 或设置 LISTENING_NODE_BIN。',
    'Node.js 24 was not found. Install it or set LISTENING_NODE_BIN.',
  ],
  [
    '找不到完整的听写间服务文件。开发模式请先在仓库根目录执行 corepack pnpm build。',
    'EarScribe service files are missing. In development, run corepack pnpm build from the repository root.',
  ],
  ['无法打开听写间页面', 'The EarScribe page could not open'],
  ['无法读取桌面配置', 'The desktop configuration could not be read'],
  ['无法保存桌面配置', 'The desktop configuration could not be saved'],
  ['无法创建启动日志目录', 'The startup log folder could not be created'],
  ['无法写入启动日志', 'The startup log could not be written'],
  ['无法创建服务进程组', 'The service process group could not be created'],
  ['无法启动本地服务', 'The local service could not start'],
  ['无法向本地服务发送启动指令', 'The startup command could not reach the local service'],
  ['本地服务启动失败', 'The local service could not start'],
  ['无法读取本地服务的状态', 'The local service status could not be read'],
  ['本地服务已退出', 'The local service stopped'],
  ['无法运行 Node.js 24', 'Node.js 24 could not run'],
  ['无法读取 Node.js 版本', 'The Node.js version could not be read'],
]);

export const copy = (value, locale) => (locale === 'en' ? (english.get(value) ?? value) : value);

export function copyFailure(value, locale) {
  const translated = copy(value, locale);
  if (locale !== 'en' || !/\p{Script=Han}/u.test(translated)) return translated;
  const match = /^(.+?) \(([\s\S]*)\)。$/.exec(value);
  const title = match && english.get(match[1]);
  if (title) return /\p{Script=Han}/u.test(match[2]) ? title + '.' : title + ' (' + match[2] + ').';
  return copy('无法完成此操作，请重试。', locale);
}

// Only capture the fixed bootstrap markup. Paths, logs and status updates are rendered separately.
export function bindStaticCopy() {
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  const nodes = [];
  while (walker.nextNode()) {
    const node = walker.currentNode;
    const key = node.data.trim().replace(/\s+/gu, ' ');
    if (english.has(key)) nodes.push({ node, original: node.data, key });
  }
  const attributes = [
    ...document.body.querySelectorAll('[aria-label], [title], [placeholder]'),
  ].flatMap((element) =>
    ['aria-label', 'title', 'placeholder'].flatMap((attribute) => {
      const key = element.getAttribute(attribute);
      return english.has(key) ? [{ element, attribute, key }] : [];
    }),
  );
  return (locale) => {
    for (const { node, original, key } of nodes)
      node.data = locale === 'en' ? copy(key, locale) : original;
    for (const { element, attribute, key } of attributes) {
      element.setAttribute(attribute, copy(key, locale));
    }
  };
}
