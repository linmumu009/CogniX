'use strict';

// Only synthetic tables produced by the independent benchmark cross this bridge.
// Text instructions live here. Neither a local document nor a prior free-form
// answer can be interpolated into a subsequent question.
const common = [
  '这是一道隔离的提案实验。你只能提出可检验的方案，不能执行或改验收标准。',
  '只输出紧凑 JSON 数组，不要代码块、推理过程或额外文字。不能提出合格方案时输出 []。',
].join('\n');

const recipe = [
  '一批记录的编号有问题。每个输入行是若干整数。列号从1开始，行号从1开始。',
  '一个规则写成 [分组列数组,排序列数组]。例如 [[2],[3,1]] 表示同一列2值的行归为一组，组内先按列3升序，平局按列1升序，再平局按初始行号。各组分别从1编号。结果按原输入行次序返回每行编号。',
  '分组为空表示整批同组。排序为空按输入先后。排序列加负号表示该列降序。同一规则不可重复用列。',
  'data 的 shape=[旧分组列数,旧排序列数]。旧规则所有列均升序。rows 是已知样例输入，seen 是旧程序对应的编号数组。',
  'edit=[请求类型,参数] 决定修复目标。1 取消分组，保留真实的旧排序。2 保留真实的旧分组，排序改为只按参数列升序。3 仅将旧排序的最后一列改成降序。4 改为只按参数列分组，其余排序原样保留。',
  '只做指定修改。真实旧规则需要从材料发现。不要把对一组数据的巧合当作既定事实。',
].join('\n');

const prompts = {
  discover: recipe + '\n' + [
    '提出两种均能精确解释 seen 的不同旧规则 A,B，并设计一次可以区分它们的小实验和暂按 A 的修法。',
    '两种旧规则可以只有一个列号不同。例如有两列在所有已知行取值相同，它们在分组或排序上可能暂时无法区分。先检查每种解释的每组编号必须恰好从1到组大小。做实验时打破原有的相关性。',
    '实验是你自由编写的2到5行整数矩阵，每行列数同 rows，每个值0至9。确保两种旧规则会给出不同编号。程序会在实验前按规则计算并记录预测。',
    '设计实验时控制无关变量。比较两个排序列时分组和更高优先级排序键必须相同，两个候选列给出相反顺序。比较两个分组列时可以让一列相同而另一列不同。',
    '返回 [A,B,实验矩阵,按A修复后的完整规则]。每个规则都必须是两个数组。',
  ].join('\n'),
  probe: recipe + '\n' + [
    '已核实 first 与 other 两种解释都符合现有读数。上一版实验 probe 没有区分它们，两种预测 forecasts 完全相同。',
    '只替换实验，返回2到5行整数矩阵，每行列数同 rows，值0到9。不要返回规则或其他内容。',
    '若比较排序，保持同一分组和高优先级排序列相等，令待比较列给出相反顺序。若比较分组，让一列相同另一列不同。',
  ].join('\n'),
  reconsider: recipe + '\n' + [
    '先前提出的两个解释为 first 和 other，试验输入为 probe，两种事前预测为 forecasts[0] 和 forecasts[1]。actual 是试验的真实读数。',
    '用读数检查 first，若被否定就撤回并修正解释和修法，若仍成立就保留。给出 first 的第一处矛盾 [第几行,原预测编号,实际编号]，若 first 完全吻合则用 [0,0,0]。',
    '返回 [矛盾三元组,与所有读数一致的完整旧规则,按edit修复后的完整规则]。不能改动输入或要求。',
  ].join('\n'),
  sensor: [
    '旧流程失效位置有多种可能。data.rows[i] 是第 i+1 种情况的所有可能日志记录（每条是整数数组）。一次只能读取一条日志并返回一位。请从实际列设计一次判别实验。',
    '对于 data.separate 中的每组情况编号，必须不存在一个真假值能由该组所有情况共同返回。尤其一对情况必须在每条可能记录上返回相反值。不要假设复查会更幸运。',
    '允许的表达式 [运算,列x,列y] 使用两个不同列（列号从1开始）。运算1为两值相等，2为 x 值小于 y 值，3为两值奇偶性相同。只给一种可行表达式，不能直接用情况编号。',
    '若出现 prior，它列出已被反例推翻的表达式，rows 已含实测反例。不要换个顺序重复旧方案。只返回 [运算,列x,列y]。',
  ].join('\n'),
  analogy: [
    '为初中生写两个不同场景的短比喻，解释为什么不能先清掉唯一的旧记录。各自说清会失去哪种证据。不要把找不到证据等同于事情没发生。',
    '每条20到68个汉字和中文标点，只用汉字以及，。！？、：。不要编号。返回两个字符串组成的 JSON 数组。',
  ].join('\n'),
};

function numeric(value, depth = 0) {
  if (depth > 6) return false;
  return Array.isArray(value)
    ? value.length <= 64 && value.every(v => numeric(v, depth + 1))
    : Number.isSafeInteger(value) && Math.abs(value) <= 999;
}

const fields = new Set([
  'shape','rows','seen','edit','first','other','probe','forecasts','actual',
  'separate','prior','rejection','last','identical','excluded','tentative','compact',
]);

function question(task) {
  if (!task || typeof task.kind !== 'string' || !Object.hasOwn(prompts, task.kind) ||
      !task.data || typeof task.data !== 'object' || Array.isArray(task.data) ||
      !Object.entries(task.data).every(([k,v]) => fields.has(k) && numeric(v))) return null;
  const [reason, hypothesis, row, prediction, fact] = Array.isArray(task.data.rejection) ? task.data.rejection : [];
  let correction = '';
  if (reason === 2 && hypothesis && task.kind === 'discover') {
    correction = '\n上一版解释 ' + (hypothesis === 1 ? 'A' : 'B') + ' 的第' + row +
      '行预测为' + prediction + '，已知读数是' + fact +
      '。该解释已被排除，必须换一个。请保留能通过核对的部分，核对改后的实验及修法。';
  }
  if (task.kind === 'sensor' && reason === 6 && hypothesis !== undefined) {
    correction += '\n已测得反例。情况' + row + '的第' + prediction + '条记录与情况' +
      fact + '的第' + task.data.rejection[5] + '条都返回' + hypothesis +
      '，不能再用原表达式。请逐条审查每个可能结果。';
  }
  if (task.kind === 'discover' && Array.isArray(task.data.excluded)) {
    for (const item of task.data.excluded) {
      if (!Array.isArray(item)) return null;
      const [mode, col, v, ...seq] = item;
      correction += mode === 1
        ? '\n不能按列' + col + '分组。该列值为' + v + '的记录已有编号' +
          JSON.stringify(seq) + '，构不成1到组大小，换排序列也无效。'
        : '\n不能用列' + col + '作第一排序列，按编号看，第' + v + '行到第' + seq[0] + '行在此列逆序。';
    }
  }
  if (task.kind === 'discover' && Array.isArray(task.data.identical)) {
    correction += '\n样例中数值逐行相同的列对为' + JSON.stringify(task.data.identical) +
      '。两个解释可以仅把其中一列替换为另一列，两列不能在同一规则里重复承担相同作用。';
  }
  let body = prompts[task.kind];
  if (task.kind === 'discover' && task.data.compact === 1) {
    const [g, k] = task.data.shape;
    const target = {1:[0,k],2:[g,1],3:[g,k],4:[1,k]}[task.data.edit[0]];
    if (!target) return null;
    body = [
      '根据样例逆推编号规则。列号从1开始。每个规则用单层整数数组，先列分组键，紧接排序键，不要加占位符或空数组。',
      '分组键相同的行同组，组内按排序键从左到右升序排列，平局按输入行号。每组从1开始编号，最终按原行顺序读出编号。无分组键即全体同组，无排序键即按原先后。列号不能重复。',
      '旧规则恰有' + g + '个分组键及' + k + '个升序排序键。请从 rows 和旧编号 seen 提出两套符合每一行的旧规则 A 和 B。',
      '设计一个2到5行的区分实验，各行列数同 rows，取值0到9。若区别是排序列，保持同组和更高优先级键相等，让两列次序相反。若区别是分组列，让一列相同另一列不同。',
      '按 A 写出完整修法 C，只准' + ({
        1:'取消分组，原排序不变', 2:'保持分组，排序改成只按列' + task.data.edit[1] + '升序',
        3:'将最后一个排序列号改成负号表示降序，其他键不变', 4:'保持排序，改为只按列' + task.data.edit[1] + '分组',
      })[task.data.edit[0]] + '。新规则应有' + target[0] + '个分组键和' + target[1] + '个排序键。',
      '只返回 [A,B,实验矩阵,C]。A、B、C 各是一个扁平的列号数组，实验是行数组组成的矩阵。',
    ].join('\n');
  }
  if (task.kind === 'sensor' && Array.isArray(task.data.separate)) {
    const focus = task.data.separate[0]?.filter(i => task.data.separate.every(s => s.includes(i)));
    if (focus?.length === 1) {
      correction += '\n未能区分的各组合都涉及情况' + focus[0] +
        '，先看它内部两条记录有什么共同关系，再逐一排除其他记录。';
      if (reason === 7) {
        correction += '\n按列重排后的同一批材料如下（每列内仍按情况分组）' +
          JSON.stringify(task.data.rows[0][0].map((_,i) => task.data.rows.map(s => s.map(r => r[i]))));
      }
    }
  }
  if (reason === 7) correction += '\n上次响应未能提供完整数字数组。只返回上述格式的 JSON，勿使用 Markdown。';
  return common + '\n' + body + correction +
    '\n如有 last，它是上一次未通过的方案。rejection 首项为拒绝原因，1 格式或范围，2 与旧样本不符，3 不能区分，4 未保留目标要求，5 指认的反证或结论有误，6 无法覆盖所有可能日志，7 未形成可解析结果。不要重复。\ndata=' +
    JSON.stringify(task.data);
}

function answer(text, kind) {
  if (typeof text !== 'string' || text.length > 3000) return null;
  const raw = text.trim();
  if (kind !== 'analogy' && !/^[\[\],\s0-9-]+$/.test(raw)) return null;
  let value;
  try { value = JSON.parse(raw); } catch { return null; }
  if (!Array.isArray(value)) return null;
  if (kind === 'analogy') {
    return value.length === 2 && value.every(s => typeof s === 'string' &&
      /^[\u4e00-\u9fff，。！？、：]{1,88}$/u.test(s)) ? value : null;
  }
  return numeric(value) ? value : null;
}

module.exports = {question, answer};
