# 第42轮验收：可保存的能力失配与功能禁用（2026-11-02）

基线bcc54e8。不改数据库schema，不读取真实secrets，不自动改写已有v2文件，不操作4402或他方worktree，不在根目录构建。

## 实现

- validateModelFeatureAssignments只校验服务商/模型引用存在。能力或功能协议不匹配可保存，featureStatus仍按原原因返回不可用，resolveFeatureModel仍拒绝调用。
- DELETE被引用服务商、PATCH删除/改名被引用模型、PUT features引用不存在的服务商/模型均409。文案分别为“服务商仍被功能使用”或“模型仍被功能使用”。ModelFeatureAssignmentError携带精确引用；details.features只含真正受影响的功能，并保留inherited标记，off不算引用。未知异常不再被包装为配置400。
- ModelFeatureAssignment扩展为对象|null|'off'；四个子功能null跟随默认，off明确关闭。defaultText/speech的off在读取解析与保存时归一为null，因此公开off=false，表示未设置，而不是额外禁用状态。
- resolvedFeatures增加off:boolean。子功能off返回available:false、providerId/model/providerName/protocol均null，reason为对应“未启用”；inherited=false。没有真实API调用。
- 新v1内存转换让translation/cloze/summary/subtitleVision为null，默认文字和语音不变。保留text/vision双能力仅为兼容旧版同服务商识别字幕行为，用户可以取消。已有v2显式分配不自动转换；读取不改变字节和mtime，首次新接口保存才沿用原备份/原子写入机制。

## 调用点核对

| 调用点                                                      | off行为                                                                            |
| ----------------------------------------------------------- | ---------------------------------------------------------------------------------- |
| authoring-revision-routes翻译入口                           | 400返回status.reason，修掉原先通用未配置文案覆盖禁用原因的问题                     |
| worker job-handlers/translation                             | resolveFeatureModel(translation)拒绝，原因“句子翻译未启用”                         |
| worker library-export-translation / shelf-export-plan       | 按未配置处理，可选翻译留空，计划warning带禁用原因；不构造provider                  |
| material-generation-routes / generation/validate-generation | AI挖空入口和worker均使用cloze解析的不可用原因；规则挖空仍可用                      |
| generation/summarize-session                                | 显式summary off报“学习总结未启用”，不调用模型；普通未配置保留原本的本地规则归纳    |
| runtime api-subtitle-ocr                                    | resolveFeatureModel(subtitleVision)拒绝，原因“画面字幕识别未启用”；本地OCR不受影响 |

## 测试与当前边界

runtime和HTTP测试覆盖本次DeepSeek类复现、能力/协议失配可保存及读取原因、精确409引用、off往返、默认/语音off归一、v1迁移和v1/v2读取不改文件。调用点回归验证翻译拒绝和总结任务失败原因，spy证明不调用provider。

最初check被Web和e2e模型夹具对off联合类型的读取阻断。用户明确授权后，仅按事先准备的frontend-off-type-guard.patch、e2e-off-type-guard.patch应用两处最小类型守卫，Codex没有其他Web/e2e改动。完整“不使用”UI由Claude接入。隔离候选check和全量单测通过后才提交；FE-52记录契约与本轮文件权限例外。

## 最终验证索引

每笔提交的准确tree均独立check+全量单测，通过证据记录round42/commit-verification.json。最终根check/单测/Python记录root-final-checks.json；在隔离worktree运行pnpm build与无重试全量Playwright，准确SHA、日志和根/镜像源码SHA256记录final-validation.json，只有overallExitCode=0才交付。若Claude在本轮期间合入前端提交，保留它们并验证最新组合，不重写历史。

函数AST结果functions-after.json；根dist哈希、大小和mtime对照root-dist-comparison.json。没有数据库schema或依赖变更，不部署4402，不启动第43轮。所有模型测试使用临时目录生成的假配置，无真实云调用。
