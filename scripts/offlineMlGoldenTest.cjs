const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const ts = require('typescript');

const root = path.resolve(__dirname, '..');
const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'trackyo-offline-ml-'));

try {
  const program = ts.createProgram({
    rootNames: [
      path.join(root, 'src', 'services', 'offlineMlEngine.ts'),
      path.join(root, 'src', 'services', 'duplicateEntry.ts'),
      path.join(root, 'src', 'services', 'financeData.ts'),
    ],
    options: {
      rootDir: path.join(root, 'src'),
      outDir: temp,
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2020,
      resolveJsonModule: true,
      esModuleInterop: true,
      strict: true,
      skipLibCheck: true,
    },
  });
  const diagnostics = ts.getPreEmitDiagnostics(program);
  assert.equal(diagnostics.length, 0, ts.formatDiagnosticsWithColorAndContext(diagnostics, {
    getCurrentDirectory: () => root,
    getCanonicalFileName: (fileName) => fileName,
    getNewLine: () => '\n',
  }));
  program.emit();

  const engine = require(path.join(temp, 'services', 'offlineMlEngine.js'));
  const { scoreRecentDuplicate } = require(path.join(temp, 'services', 'duplicateEntry.js'));
  const { normalizeAppData } = require(path.join(temp, 'services', 'financeData.js'));

  const sms = 'HDFC Bank: Rs. 240.00 debited to Swiggy on 02-06-2026. UPI ref 123456789012.';
  const amount = engine.extractAmountConfidence(sms);
  assert.equal(amount.value, 240);
  assert.ok(amount.confidence >= 0.9);
  const normalizedSms = engine.normalizeTransactionText(sms, 'SMS');
  assert.match(normalizedSms.value, /Swiggy/i);
  assert.doesNotMatch(normalizedSms.value, /123456789012|240\.00/i);
  assert.ok(engine.estimateSmsConfidence(sms, 'Swiggy', amount.value, 'Debit').confidence >= 0.8);

  const receipt = engine.parseReceiptOcrText(
    'PUNJAB GRILL\nDate: 02-06-2026\nChicken Tikka ₹420.00\nNaan ₹80.00\nGrand Total ₹500.00',
  );
  assert.equal(receipt.merchant, 'PUNJAB GRILL');
  assert.equal(receipt.total, 500);
  assert.equal(receipt.items.length, 2);
  assert.ok(receipt.items.every((item) => item.group === 'Food'));

  const now = 1_780_000_000_000;
  const transaction = (id, merchant, transactionAmount, accountId = 'bank') => ({
    id: `transaction-${id}`,
    merchant,
    amount: transactionAmount,
    date: '2026-06-02',
    type: 'Debit',
    category: 'Food & Dining',
    source: 'SMS',
    accountId,
    tags: [],
    isWasteful: false,
    wastefulReason: '',
    notes: '',
  });
  const candidate = transaction(now, 'Swiggy order', 242);
  const match = scoreRecentDuplicate(
    [transaction(now - 4 * 60_000, 'Swiggy', 240)],
    candidate,
    { bank: 'UPI account' },
    now,
  );
  assert.ok(match);
  assert.match(match.reason, /₹242.*UPI account.*4m ago/);
  assert.equal(scoreRecentDuplicate(
    [transaction(now - 11 * 60_000, 'Swiggy', 240)],
    candidate,
    {},
    now,
  ), undefined);
  assert.equal(engine.extractAmountConfidence('No amount here').confidence, 0);
  const oldBackup = normalizeAppData({});
  assert.deepEqual(oldBackup.offlineLearning, {
    merchantTokens: {},
    merchantOverrides: {},
    timeBuckets: {},
    amountBuckets: {},
  });
  assert.equal(oldBackup.settings.notificationsEnabled, false);
  assert.equal(oldBackup.settings.dailyReminderTime, '21:00');
  const notificationSettings = normalizeAppData({
    settings: { notificationsEnabled: true, dailyReminderTime: '20:45' },
  });
  assert.equal(notificationSettings.settings.notificationsEnabled, true);
  assert.equal(notificationSettings.settings.dailyReminderTime, '20:45');
  assert.equal(normalizeAppData({ settings: { dailyReminderTime: '25:99' } }).settings.dailyReminderTime, '21:00');
  const boundedWeights = normalizeAppData({
    offlineLearning: {
      merchantOverrides: {
        swiggy: { categories: { 'Food & Dining': 80, Shopping: -1 }, accounts: { bank: 2 } },
      },
    },
  });
  assert.equal(boundedWeights.offlineLearning.merchantOverrides.swiggy.categories['Food & Dining'], 20);
  assert.equal(boundedWeights.offlineLearning.merchantOverrides.swiggy.categories.Shopping, undefined);

  console.log('Offline ML golden cases passed (SMS, OCR, duplicate scoring, edge cases).');
} finally {
  fs.rmSync(temp, { recursive: true, force: true });
}
