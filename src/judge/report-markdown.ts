import type { JudgeReport } from '../core/types.js';

export function renderJudgeReportMarkdown(report: JudgeReport): string {
  const lines: string[] = [
    `# EDA-Bench 评测报告 · \`${report.runId}\``,
    '',
    `- **最终裁决（4-State）**：\`${report.verdict}\`（确定性得分：**${report.score}/100**）`,
    `- **任务 ID**：\`${report.taskId ?? 'ad-hoc'}\``,
    `- **工程路径**：\`${report.projectPath}\``,
    `- **客户端版本**：\`${report.cliVersion}\``,
    `- **总耗时**：${report.totalDurationMs} ms`,
    '',
    '## 五层确定性裁判明细',
    '',
    '| 层级 | 状态 | 耗时 (ms) | 摘要 |',
    '|---|---|---|---|',
  ];
  for (const l of report.layers) {
    lines.push(`| \`${l.layer}\` | **${l.verdict}** | ${l.durationMs} | ${l.summary.replace(/\|/g, '\\|')} |`);
  }
  const allFindings = report.layers.flatMap((l) =>
    l.findings.map((f) => ({ layer: l.layer, ...f })),
  );
  if (allFindings.length > 0) {
    lines.push('', '## 异常与告警详情', '');
    for (const f of allFindings) {
      lines.push(
        `- **[${f.layer} / ${f.severity.toUpperCase()} / \`${f.code}\`]** ${f.location ? `(\`${f.location}\`) ` : ''}${f.message}`,
      );
    }
  }
  return `${lines.join('\n')}\n`;
}
