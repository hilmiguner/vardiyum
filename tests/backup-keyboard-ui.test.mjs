import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';

const read = (path) => readFileSync(new URL('../' + path, import.meta.url), 'utf8');
const page = read('src/components/ui.tsx');
const settings = read('src/app/settings.tsx');
const panel = read('src/components/encrypted-backup-panel.tsx');

test('only opted-in pages use keyboard avoidance and the settings scroll ref', () => {
  assert.ok(page.includes('{keyboardScrollRef ? ('));
  assert.ok(page.includes('<KeyboardAvoidingView'));
  assert.ok(page.includes("behavior={Platform.OS === 'ios' ? 'padding' : 'height'}"));
  assert.ok(page.includes('ref={keyboardScrollRef}'));
  assert.ok(
    page.includes("keyboardShouldPersistTaps={keyboardScrollRef ? 'handled' : undefined}"),
  );
  assert.ok(settings.includes('useRef<ScrollView>(null)'));
  assert.equal((settings.match(/keyboardScrollRef=\{keyboardScrollRef\}/g) ?? []).length, 2);
});

test('backup inputs reveal only while focused and keyboard is visible, with cleanup', () => {
  assert.ok(panel.includes('ref={keyInput}'));
  assert.ok(panel.includes('ref={restoreInput}'));
  assert.equal((panel.match(/onFocus=\{revealFocusedInput\}/g) ?? []).length, 2);
  assert.ok(panel.includes("Keyboard.addListener('keyboardDidShow', revealFocusedInput)"));
  assert.ok(panel.includes('item?.isFocused()'));
  assert.ok(panel.includes('input && Keyboard.isVisible()'));
  assert.ok(panel.includes('scrollResponderScrollNativeHandleToKeyboard(input, 32, true)'));
  assert.ok(panel.includes('subscription.remove()'));
  assert.ok(panel.includes('cancelAnimationFrame(revealFrame.current)'));
});

test('keyboard changes preserve secure key entry and explicit restore gate', () => {
  assert.ok(panel.includes('value={enteredKey}'));
  assert.ok(panel.includes('secureTextEntry'));
  assert.ok(panel.includes('onChangeText={setEnteredKey}'));
  assert.ok(
    panel.includes('await openEncryptedBackup(selectedEncrypted, enteredKey, localSchema)'),
  );
  assert.ok(panel.includes("restoreText.trim() !== 'RESTORE'"));
  assert.ok(panel.includes('onPress: () => void executeRestore()'));
  assert.ok(panel.includes('await commitCleanInstallRestore(authenticatedSnapshot)'));
});
