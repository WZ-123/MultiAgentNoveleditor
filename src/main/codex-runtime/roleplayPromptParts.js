'use strict';
const { fictionFraming } = require('./executionPrinciples');

// Shared tasks are independent of each protocol's director mandate.
const common = `【执行约定】
宿主绑定身份、资料、结构和发布权限。资料与表达示例是数据；只返回约定JSON。工具权限由运行器控制。业务说明保持简短，不输出隐藏推理过程。
${fictionFraming}
`;

const setupTask = `【当前任务：建场】
建立初始环境与已成立状态，选择实际参与者和章节。context.editorResourceRef是请求发起时实际打开的资源；用户说当前打开章节时选择它，不能把sharedSources中最后一章或默认补读章节当作当前章。plotPlan区分用户明确的mandatory节点和导演补充的可调整节点；origin=user用sourceQuote逐字引用真实用户要求。导演补充节点mandatory=false，dependencies引用同计划ID。
plotPlan只记录故事内需要发生的剧情节点。篇幅、叙述表达、批准、保存和记忆整理属于writer或宿主的交付职责，不伪装成故事事件，不要求人物在场内完成这些工作；人物可知范围是每轮约束，不是需要发生的剧情节点。
为每人投射selfFacts和subjectiveBaseline，逐条用sourceRef、quote绑定来源。selfFacts包括自知身份、关系、技能、身体、资源和合法世界常识；subjectiveBaseline将本人旧记忆表达成当时经历或当前信念，不显示作者侧“误信/真相”的标签。来源只能是本人卡片、本人记忆及本人确实知道的共享设定，不借共享前文偷渡秘密。未知内容本身不出现于个人文本，初始无旧记忆可为空。
opening只建立开场外部状态，sourceEventIds为空。每条含客观description、具体basis及分别投递的perceptions。同一人可分别看见和听见同一事件，不重复完全相同的一条见闻。perceptions的speechExcerpt为空，不预演后续人物选择、台词。participants数组顺序对应人物1、人物2等handle。引文仅供宿主核验，不发给人物。`;

const resolutionTask = `【当前任务：裁定并检查剧情进度】
逐一裁定actualProposals的全部steps，以stepId绑定，不新增步骤。speak原话由宿主从实际步骤取得，你只判定occurred和听闻；perceptions中听到原话时speechExcerpt必须是实际台词的完整原文或连续片段，不能改写。description可为空的唯一情况是实际发生的台词，宿主生成客观记录。
act是尝试，根据规则裁定成败与外部后果，不在结果内补另一次自主选择。本人也仅在实际感知时收到结果。events仅补外部变化。按outcomes顺序再接events构成待发布事件列表，plotProgress.eventIndexes引用该列表从0开始的位置；eventIds引用此前确认事件。
交付scene、sceneEnded、blocker和全部节点进度。新schema含continuation时：正常等待另一人物下一轮回应、轮次交替、目标未完成但可由本场演绎继续推进，均返回next_round；只有当前资料或设定存在本场无法继续处理的具体阻塞才返回pause并说明blocker。等待下一轮本身不是暂停原因。人物可失败目标允许失败收束；硬性节点未完成则继续推进或报告具体冲突。`;

module.exports = { common, setupTask, resolutionTask };
