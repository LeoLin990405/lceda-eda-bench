import assert from 'node:assert/strict';
import test from 'node:test';
import vm from 'node:vm';
import {
  buildClientErrorExplainerJs,
  explainDiagnosticEntry,
  renderExplainedDiagnosticHtml,
  translateLayerLabel,
  translateRawLogToZh,
} from '../core/error-explainer.js';
import { renderCalibrationPortalHtml } from '../report/portal-pages.js';
import { renderStudioHtml } from '../studio/studio-ui.js';

test('error-explainer translates known EDA/LCSC/Fab/SignOff codes to plain Chinese while preserving exact raw log', () => {
  const i2c = explainDiagnosticEntry({
    code: 'L4_SIM_I2C_RISETIME',
    severity: 'error',
    location: 'R1 (I2C_SDA)',
    message: 'I2C rise time 4236.5 ns exceeds 300 ns Fast-Mode spec.',
    rawLog: 'ngspice .tran trace: R1=100k, Cbus=50pF, Tr=4236.5ns',
  });
  assert.equal(i2c.severity, 'error');
  assert.ok(i2c.zhTitle.includes('I2C'));
  assert.ok(i2c.zhSummary.includes('4236.5 ns'));
  assert.ok(i2c.zhAction && i2c.zhAction.includes('2.2k'));
  assert.equal(i2c.hasRawDetail, true);
  assert.ok(i2c.rawDetail.includes('L4_SIM_I2C_RISETIME'));
  assert.ok(i2c.rawDetail.includes('R1=100k'));

  const signoff = explainDiagnosticEntry({
    code: 'SIGNOFF-THERMAL-PAD',
    severity: 'info',
    message: 'Review GTP/GBP paste stencil windowing and thermal via tenting/plugging before fab release.',
  });
  assert.equal(signoff.zhTitle, '散热焊盘钢网开窗与过孔处理');
  assert.ok(signoff.zhAction && signoff.zhAction.includes('GTP/GBP'));
  assert.ok(signoff.rawDetail.includes('Review GTP/GBP'));

  const wildQuote = translateRawLogToZh(
    'Failed to parse exported netlist JSON: Error: Invalid Closing Quote: found non trimable byte after quote at line 38',
  );
  assert.ok(wildQuote.includes('第 38 行'));
  assert.ok(wildQuote.includes('双引号'));

  const drc = translateRawLogToZh('DRC failed: SCH=0, PCB=2248 error(s), ratlines=4.');
  assert.ok(drc.includes('原理图 0 处错误'));
  assert.ok(drc.includes('PCB 2248 处错误'));
  assert.ok(drc.includes('飞线 4 条'));

  assert.equal(translateLayerLabel('L3_DRC', 'zh'), 'L3 电气与物理 DRC');
  assert.equal(translateLayerLabel('L3_DRC', 'en'), 'L3_DRC');
});

test('error-explainer folds raw logs inside closed <details> and keeps Portal/Studio free of AI-slop emoji chrome', () => {
  const html = renderExplainedDiagnosticHtml(
    {
      code: 'PCB_SYNC_ORPHAN_FOOTPRINT',
      severity: 'error',
      location: 'J99',
      message: 'Orphan footprint J99 on PCB not present in schematic.',
    },
    'zh',
  );
  assert.ok(html.includes('PCB 存在多余的孤立封装'));
  assert.ok(html.includes('<details class="raw-log-fold">'));
  assert.ok(!html.includes('<details class="raw-log-fold" open'));
  assert.ok(html.includes('PCB_SYNC_ORPHAN_FOOTPRINT'));

  assert.doesNotThrow(() => new vm.Script(buildClientErrorExplainerJs()));

  const studioHtml = renderStudioHtml();
  assert.ok(!studioHtml.includes('☁'));
  assert.ok(!studioHtml.includes('⚙'));
  assert.ok(studioHtml.includes('id="kbAgentLogBox"'));

  const calHtml = renderCalibrationPortalHtml([], [], [], [], null, 'zh', null, null);
  assert.ok(!calHtml.includes('✅'));
  assert.ok(!calHtml.includes('❌'));
  assert.ok(!calHtml.includes('STAGE 0'));
});
