# 第39轮验收：删除旧服务商设置与拆分服务端（2026-11-01）

## 范围与环境

基线为 `9f8cf23`。本轮只改后端、测试夹具和相关文档，不改 Web、数据库 schema、挖空算法、权重或识别模型。未读取真实 secrets、未调用云服务；未操作4402、listening-4402、fe-claude。构建及浏览器验证只在 round39 的隔离 worktree 进行，端口4319。测试均使用自己生成的临时配置。

## P1：旧设置接口退场

- `GET /settings` 只返回 preferences 和 runtime。现有写方法是 `PATCH /settings`；带有 providers 属性（包括 null/false/空对象）一律400，不静默丢弃。`PUT /settings` 原本不存在，仍404。
- 删除 `POST /providers/:kind/test` 及旧连接测试，旧地址404。新的模型设置接口不变。
- 删除 readProviders/writeProviders/publicProviders、legacyProvidersFromSettings/publicLegacyProviders、旧模型槽保存方法及无调用方的 ProviderConfigView、LearnerSettings.providerConfigs。V1结构只留在读取转换边界；LegacyProviderValue现在只是已解析功能连接的传输类型，不再继承V1槽类型。
- 读取V1→内存转换V2不写盘；新接口首次显式保存前，原字节备份到 secrets.v1.json（0600、已存在不覆盖），然后原子写V2。失败时保持旧文件。没有启动时写回路径。
- ServiceSettings实际定义在Web私有API类型中，基线已经只含preferences/runtime；contracts没有这个同名类型。本轮未编辑Web，也无需前端再移除字段。
- `legacy-settings-removal.test.ts`验证HTTP读取不含providers/providersDeprecated或测试密钥、V1字节及mtime不变、读取不产生备份、首次保存生成精确备份和V2；runtime测试覆盖读取构造provider的字节/mtime/inode不变、0600、不覆盖与失败路径。旧接口测试明确验证400与404。夹具改用V2保存接口，不保留旧写入口。

### Worker配置读取核对

下表包括用户提到的providers引用文件以及实际配置解析入口；仅导入适配器类型不等于读取旧设置。

| 文件                                                                                                           | 修改前                                         | 修改后                                                            |
| -------------------------------------------------------------------------------------------------------------- | ---------------------------------------------- | ----------------------------------------------------------------- |
| ocr-import-stages.ts                                                                                           | readProviders(dir).ocr                         | readModelSettings(dir).documentParser（本轮唯一生产配置读取替换） |
| job-handlers/translation.ts                                                                                    | resolveFeatureModel(translation).legacyConfig  | 不变，按功能解析                                                  |
| translate-segments.ts                                                                                          | 上述已解析配置及连接身份                       | 不变                                                              |
| library-export-translation.ts                                                                                  | resolveFeatureModel(translation).legacyConfig  | 不变                                                              |
| library-export.ts                                                                                              | 传入已解析翻译provider                         | 不变                                                              |
| generation/validate-generation.ts                                                                              | resolveFeatureModel(cloze/speech).legacyConfig | 不变                                                              |
| generation/generate-clozes.ts                                                                                  | 校验阶段解析出的cloze连接                      | 不变                                                              |
| generation/summarize-session.ts                                                                                | resolveFeatureModel(summary).legacyConfig      | 不变                                                              |
| transcribe-excerpt-task.ts                                                                                     | resolveFeatureModel(speech).legacyConfig       | 不变                                                              |
| generation/alignment-transcription.ts、alignment-matching.ts、save-alignment.ts                                | 校验阶段解析出的speech连接                     | 不变                                                              |
| worker-adapters.ts                                                                                             | provider工厂与已解析连接类型                   | 不变，不读取槽设置                                                |
| model-cloze-generator.ts、merge-transcriptions.ts、transcribe-excerpt.ts、transcription-provider.ts、runner.ts | @listening/providers的类型/适配器/错误         | 不变，不读取设置投影                                              |

脚本audit-library-export/probe-visual-provider也已移除旧读写API引用；本轮没有执行其云调用。生产目录中旧投影/旧写方法的引用已清零。

## P2：服务端组装与路由模块

在开始拆分之前运行 `pnpm exec vitest run apps/server`：`Test Files 28 passed (28)`、`Tests 150 passed | 2 skipped (152)`，16.72秒（server-baseline.log）。P2没有修改测试断言或导入；P1测试变更单独提交。

- ServerContext显式持有runtime、parser、activity、enrichSession、exerciseVersionId、settings；RequestActivity持有activeWrites/activeHandlers。
- server-lifecycle负责host/origin/维护互斥钩子和统一路由包装；request-scope/错误映射原样复用。重建中仍返回200、Cache-Control:no-store和 `{data:null,rebuilding,requestId}`。不改变提交后失败语义或客户端中止处理。
- exercise-routes、session-routes、learning-history-routes、review-routes承接练习/会话/错词/复习与统计。
- material-content/upload/revision/generation-routes、document-parse-routes承接材料详情、上传、修订和生成；source-routes、backup-routes、media-routes承接来源、备份恢复和播放。
- settings-routes、health-routes、task-asset-cleanup分别承接偏好、健康检查和删除任务的资源清理。server.ts只创建Fastify、注册插件/钩子和挂载模块，保留原静态站点及关闭逻辑。
- authoring按revision/video/subtitle/export拆分；模型设置按schema/provider/feature/共享校验拆分；任务按输入校验和公开投影拆分，注册路由直接留在task-routes，不加纯转发层。
- 逐个审查子代理diff；拒绝了只转发的task路由包装，合回实际注册函数。纯提取保留原键名、文案、校验顺序和副作用。
- 静态AST对照P1提交0dd9d0d：136个字面量路由的方法、路径和显式预算前后完全相同，增删均0；动态注册由HTTP回归覆盖。证据route-surface-comparison.json。

server.ts从963行缩到109行（包含导入）；以下为TypeScript AST包含起止行、嵌套回调单独计数、排除测试的排行。原4个>150行函数现为0。

| 排名 | 拆分前（函数/行）                                            | 拆分后（函数/行）                                                     |
| ---- | ------------------------------------------------------------ | --------------------------------------------------------------------- |
| 1    | server.ts · buildServer / 865                                | local-import-routes.ts · registerLocalImportRoutes / 141              |
| 2    | authoring-routes.ts · registerAuthoringRoutes / 261          | local-import-routes.ts · handle / 136                                 |
| 3    | model-settings-routes.ts · registerModelSettingsRoutes / 205 | material-upload-routes.ts · registerMaterialUploadRoutes / 134        |
| 4    | task-routes.ts · validateCompleteInput / 184                 | task-routes.ts · registerTaskRoutes / 133                             |
| 5    | local-import-routes.ts · registerLocalImportRoutes / 141     | ingestion-routes.ts · registerIngestionRoutes / 118                   |
| 6    | local-import-routes.ts · handle / 136                        | exercise-routes.ts · registerExerciseRoutes / 115                     |
| 7    | task-routes.ts · registerTaskRoutes / 133                    | model-settings-provider-routes.ts · registerModelProviderRoutes / 113 |
| 8    | ingestion-routes.ts · registerIngestionRoutes / 118          | library-routes.ts · registerLibraryRoutes / 95                        |
| 9    | library-routes.ts · registerLibraryRoutes / 95               | audio-region-routes.ts · registerAudioRegionRoutes / 92               |
| 10   | audio-region-routes.ts · registerAudioRegionRoutes / 92      | authoring-video-routes.ts · registerVideoSourceRoutes / 92            |

统计脚本及完整结果：round39/measure.mjs、functions-before.json、functions-after.json。

## P3：产品用词

能力不足的中文原因使用“图片”，画面识别来源使用“画面字幕识别 API”；不更改协议内部vision键。相关断言同步更新并单独验证。

## 验证索引与交付边界

每笔提交使用其准确staged tree导出隔离候选，独立运行check和全量单测后提交；日志与tree写入round39/commit-verification.json。失败候选日志保留，未作为通过证据。服务端拆分不改测试断言。

最终根目录check、全量单测和Python测试索引为round39/root-final-checks.json。最终提交在隔离worktree执行 `pnpm build && pnpm exec playwright test`，不启用重试，准确SHA、结果、完整日志和根目录/镜像源码SHA256比较记录在round39/final-validation.json；只有overallExitCode=0且最终SHA匹配才交付。逐笔候选的完整单测结果为196个文件通过、1229项通过、2项跳过。

根dist的四个文件以本轮开始的SHA256、大小和mtime核对，结果放root-dist-comparison.json；本轮不在根目录构建。无schema或依赖升级，部署不需迁移。V1真实配置部署后仅读取时不改字节或mtime，首次通过新接口保存才备份并写V2。所有接口改动已被新Web消费，无新增前端工作。
