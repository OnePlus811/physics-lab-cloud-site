import test from 'node:test';
import assert from 'node:assert/strict';
import { PRESETS, solveScene, getPreset, normalizeScene, createEmptyScene } from '../shared/engine.js';

const near = (a, b, tol = 0.02) => Math.abs(a - b) <= tol;

test('五个预置方案都能求解且状态为 ok', () => {
  for (const p of PRESETS) {
    const r = solveScene(p.scene);
    assert.equal(r.ok, true, p.id + ' 求解失败');
    assert.equal(r.state, 'ok', p.id + ' 状态异常：' + r.statusText);
    assert.ok(r.main.current > 0, p.id + ' 电流为 0');
  }
});

test('串联：电流处处相等，电压按电阻分配', () => {
  const r = solveScene(getPreset('series').scene);
  assert.ok(near(r.main.current, 0.197, 0.003));
  const ammeter = r.ammeters[0];
  assert.ok(near(ammeter.reading, r.main.current, 1e-6));
});

test('并联：各支路电流之和等于总电流', () => {
  const r = solveScene(getPreset('parallel').scene);
  const sum = r.components;
  const total = Object.values(sum)
    .filter(c => c.type === 'resistor')
    .reduce((acc, c) => acc + Math.abs(c.current), 0);
  assert.ok(near(total, r.main.current, 0.01));
});

test('灯泡功率与灯丝电阻随温度上升', () => {
  const r = solveScene(getPreset('power').scene);
  const lamp = r.lamps[0];
  assert.ok(lamp.power > 0.2 && lamp.power < 0.5, '灯泡功率应在 0.2~0.5W：' + lamp.power);
  assert.ok(lamp.resistance > 6, '热态电阻应高于冷态：' + lamp.resistance);
  assert.ok(lamp.brightness > 0.3);
});

test('断开开关后整条支路断路，电流为零', () => {
  const scene = getPreset('series').scene;
  const sw = scene.components.find(c => c.type === 'switch');
  sw.props.closed = false;
  const r = solveScene(scene);
  assert.equal(r.state, 'open');
  assert.ok(near(r.main.current, 0, 1e-6));
});

test('电压表超量程会被标记', () => {
  const scene = getPreset('fault').scene;
  const bat = scene.components.find(c => c.type === 'battery');
  bat.props.emf = 12;
  const r = solveScene(scene);
  const volt = r.voltmeters[0];
  assert.ok(volt.overRange, '12V 电源应让 3V 量程电压表超量程');
  assert.equal(r.state === 'danger' || r.state === 'warn', true);
});

test('孤立器材不会让方程无解', () => {
  const scene = normalizeScene({
    components: [
      { id: 'bat1', type: 'battery', x: 200, y: 200, props: { emf: 6 } },
      { id: 'lamp1', type: 'lamp', x: 500, y: 200, props: { ratedVoltage: 2.5, ratedCurrent: 0.3 } },
      { id: 'sw1', type: 'switch', x: 350, y: 400, props: { closed: true } }
    ],
    wires: [
      { id: 'w1', a: { component: 'bat1', terminal: 'b' }, b: { component: 'lamp1', terminal: 'a' } },
      { id: 'w2', a: { component: 'lamp1', terminal: 'b' }, b: { component: 'bat1', terminal: 'a' } }
    ]
  });
  const r = solveScene(scene);
  assert.equal(r.ok, true);
  assert.equal(r.state, 'warn');           // 6V 点在 2.5V 灯泡上会超过额定
  assert.ok(r.lamps[0].power > 2);
});

test('空台面返回待机状态', () => {
  const r = solveScene(createEmptyScene());
  assert.equal(r.ok, true);
  assert.equal(r.state, 'idle');
  assert.equal(r.main.current, 0);
});
