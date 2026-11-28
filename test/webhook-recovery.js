'use strict';

const assert = require('assert');
const Module = require('module');

const originalLoad = Module._load;
class HomeyClass {}
Module._load = function(request, parent, isMain)
{
    if (request === 'homey')
    {
        return { SimpleClass: HomeyClass, Device: HomeyClass };
    }
    return originalLoad.call(this, request, parent, isMain);
};
const Bridge = require('../lib/LightwaveSmartBridge');
const Dimmer = require('../drivers/lwdimmer/device');

Module._load = originalLoad;

async function main()
{
    const logs = [];
    let polling = false;
    const homey = {
        settings: { get: () => false },
        app: {
            updateLog: (message) => logs.push(message),
            varToString: JSON.stringify,
            setTemporaryPolling: (enabled) => { polling = enabled; },
        },
        setInterval: () => 1,
        clearInterval: () => {},
    };
    const bridge = new Bridge(homey, 'https://example.invalid');
    bridge.getAccessToken = async () => 'token';

    let calls = 0;
    bridge._call = async () =>
    {
        calls++;
        const err = new Error('event ids not found: feature: missing');
        err.statusCode = 400;
        throw err;
    };

    assert.strictEqual(await bridge.registerWEBHooks('missing', 'feature', 'device_switch'), '');
    assert.strictEqual(calls, 1, 'missing event IDs should not be retried immediately');
    assert.strictEqual(polling, true);
    assert.strictEqual(bridge.failedWebhookRegistrations.size, 1);

    await bridge.registerWEBHooks('missing2', 'feature', 'device_dimLevel');
    assert.strictEqual(bridge.failedWebhookRegistrations.size, 2);

    bridge._call = async () => ({ id: 'webhook' });
    await bridge.registerWEBHooks('other', 'feature', 'other_switch');
    assert.strictEqual(polling, true, 'an unrelated success must not stop fallback');
    await bridge.registerWEBHooks('missing', 'feature', 'device_switch', true);
    assert.strictEqual(polling, true, 'fallback must remain while another registration is pending');
    await bridge.registerWEBHooks('missing2', 'feature', 'device_dimLevel', true);
    assert.strictEqual(bridge.failedWebhookRegistrations.size, 0);
    assert.strictEqual(polling, false);

    calls = 0;
    bridge._call = async () =>
    {
        calls++;
        const err = new Error('another bad request');
        err.statusCode = 400;
        throw err;
    };
    await bridge.registerWEBHooks('other', 'feature', 'other_switch');
    assert.strictEqual(calls, 3, 'unrelated errors retain existing retry behavior');
    assert.strictEqual(polling, true);

    const valueList = { switchId: 1, dimId: 50, energyId: 1200, powerId: 12 };
    const valuesRead = [];
    const dimmer = new Dimmer();
    dimmer.homey = { app: {
        updateLog: () => {},
        getBridge: () => ({
            getFeatureValue: async (id, values) =>
            {
                valuesRead.push([id, values]);
                return values[id];
            },
        }),
    } };
    dimmer.getName = () => 'Dimmer';
    dimmer.getData = () => ({ switch: 'switchId', dimLevel: 'dimId', energy: 'energyId', power: 'powerId' });
    dimmer.setCapabilityValue = async () => {};
    dimmer.error = () => {};

    assert.strictEqual(await dimmer.getDeviceValues(valueList), true);
    assert.strictEqual(await dimmer.getEnergyValues(valueList), true);
    assert.deepStrictEqual(valuesRead, [
        ['switchId', valueList],
        ['dimId', valueList],
        ['energyId', valueList],
        ['powerId', valueList],
    ]);

    valueList.switchId = 0;
    dimmer.getCapabilityValue = (capability) =>
    {
        assert.strictEqual(capability, 'dim');
        return null;
    };
    valuesRead.length = 0;
    assert.strictEqual(await dimmer.getDeviceValues(valueList), true);
    assert.deepStrictEqual(valuesRead, [
        ['switchId', valueList],
        ['dimId', valueList],
    ]);

    process.stdout.write('Webhook recovery tests passed\n');
}

main().catch((err) =>
{
    process.stderr.write(`${err.stack}\n`);
    process.exitCode = 1;
});
