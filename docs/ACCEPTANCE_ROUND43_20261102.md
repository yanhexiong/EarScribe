# 第43轮：本地运行环境安装、进度单位与MinerU连通性

不改Web/e2e、数据库schema、OCR/ASR参数，不读取真实secrets，不操作4402。接口完整说明见FE-53。

## A 安装环境

- POST /local-runtime/install在事务中去重queued/running的local_runtime_install任务，返回jobId，使用现有任务资源槽、取消和重试入口。
- uv优先PATH，再查用户.local/bin与.cargo/bin；无uv则找Python>=3.10创建venv并用pip。uv选择3.11，软件包依赖自身的Python约束仍由安装器检查。环境沿用显式解释器/共享env路径，uv使用allow-existing修复，不删除环境。
- local-models.json新增pythonIndex，GET /local-speech返回string|null；PUT /local-speech/python-index保存。null明确使用官方PyPI，不硬编码镜像。HTTP(S)地址拒绝凭据和查询参数，诊断URL用户信息脱敏。
- venv/install/verify阶段没有伪造百分比；验证真实import faster_whisper与rapidocr。失败中文标题，stderr尾部进入步骤detail；取消终止进程组。读取能力直接探测环境，无需重启。
- 删除全部生产端installCommand字段和手工安装命令提示，没有兼容字段。
- 回归：安装器5项覆盖uv、Python/pip回退、缺工具、网络错误、取消后原路径重试；路由与运行环境相关4文件16项通过。

真实安装：round43/real-install.mts调用真实安装器，LISTENING_LOCAL_INFERENCE_ENV、XDG_CACHE_HOME、UV_CACHE_DIR均指向scratch。venv创建0.206秒；依赖安装达到900秒验收上限后取消。未确认安装成功，也未确认成功后的实际就绪状态；不能以假工具测试替代此结论。结果round43/real-install.json和real-install.log。首次尝试在最终显式PyPI参数/allow-existing修正前启动；最终代码的安装行为由定向测试验证，真实成功仍待网络条件允许时复验。

## B 进度单位

TaskProgressStep.unit可选bytes/seconds/count，记录编解码和摘要均保留，旧行缺省兼容。语音模型与CTC下载为bytes，音频量统一seconds（原毫秒值相应换算），其余测量count保留句/帧/窗口等unitLabel。bytes与seconds不携带误导性的帧单位，速度与ETA交由前端连续轮询计算。

## C MinerU

POST /settings/document-parser/test可用未保存baseURL/apiKey或回退存储，不保存/回显密钥。15秒超时、断开中止、16KiB响应上限；查询随机不存在任务，不上传文档、不创建任务。

参考[MinerU官方v4文档](https://mineru.net/apiManage/docs)：GET /api/v4/extract/task/{task_id}，Bearer认证。识别HTTP401/403、业务A0202/A0211认证失败；-60012/-60013表示请求已经认证但任务不存在/不可访问。未知200业务错误不会误判成功。假fetch及HTTP路由8项通过；未调用真实MinerU。

## D 生命周期

在Task.recordRun统一关闭所有终态遗留running步骤为skipped；明确完成/失败由worker回调标记，用户取消关闭全部running为cancelled。不因跳到下一步骤就假定上一项完成，保留并行阶段语义。中断运行历史在重新领取前关闭，续跑不把旧running留到终态。生成阶段显式跟踪generate-cloze，在保存草稿后关闭，因此复用restore-alignment不再占据最终执行位置。currentStepKey保持最后实际回调的键，不按步骤数组插入顺序猜测。

回归覆盖中断生成、alignedRevisionId复用、generatedOutput续跑、历史步骤无running、重新执行已有key及取消。相关7文件94项通过。

## 集成验证与前端边界

- 全量单测：208文件通过，1307项通过、2项跳过。独立后端TypeScript通过，AST检查生产函数均不超过150行。
- 整仓check/build仍受保护的Web/e2e旧installCommand消费者阻断。FE-53列出所有具体消费位置和新字段；未修改前端以绕过错误。
- 构建与浏览器验证仅在round43/validation隔离worktree进行。正式pnpm -s build失败时，单独运行Vite和tsup检验打包及Playwright；这些不代表正式构建已通过。准确结果记录round43/final-validation.json。
- Python与边界检查、改动文件Prettier的结果记录各自日志。所有证据位于~/claude-scratch/round43/，无模型/学习数据提交，无真实云调用，不部署4402。

最终隔离运行结果：正式pnpm -s build退出2（仅上述Web/e2e类型错误）；单独Vite与tsup均退出0；Playwright零重试全量161 passed (9.7m)。Python 69项通过，四项边界检查通过，全部改动文件Prettier检查通过。代码验证提交f2df3c5，后续仅补验收/交接文档；final-validation.json同时记录正式构建未通过的状态，不以分开打包替代。
