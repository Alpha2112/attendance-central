import { describe, it, expect } from 'vitest';
import {
  parseMultipartJson,
  parseHikvisionXml,
  registerHikvisionPushParsers,
} from '../common/hikvision-push-body.js';
import { pushBaseUrls } from '../modules/devices/device-push-token.js';

/** Real terminal push bodies: multipart (JSON + picture) and XML. */
const boundary = 'MIME_boundary';
const json = JSON.stringify({
  dateTime: '2026-12-09T08:00:00+03:00',
  AccessControllerEvent: { majorEventType: 5, subEventType: 75, employeeNoString: '7' },
});
const picture = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x0d, 0x0a, 0xff]);
const multipart = Buffer.concat([
  Buffer.from(
    `--${boundary}\r\nContent-Disposition: form-data; name="event_log"\r\nContent-Type: application/json\r\n\r\n${json}\r\n` +
      `--${boundary}\r\nContent-Disposition: form-data; name="Picture"; filename="face.jpg"\r\nContent-Type: image/jpeg\r\n\r\n`,
    'latin1',
  ),
  picture,
  Buffer.from(`\r\n--${boundary}--\r\n`, 'latin1'),
]);

describe('multipart push body', () => {
  it('extracts the JSON event part and ignores the picture', () => {
    const out = parseMultipartJson(multipart, `multipart/form-data; boundary=${boundary}`);
    expect(out).toMatchObject({
      dateTime: '2026-12-09T08:00:00+03:00',
      AccessControllerEvent: { subEventType: 75, employeeNoString: '7' },
    });
  });

  it('handles a quoted boundary and never throws on junk', () => {
    expect(
      parseMultipartJson(multipart, `multipart/form-data; boundary="${boundary}"`),
    ).toHaveProperty('AccessControllerEvent');
    expect(parseMultipartJson(Buffer.from('garbage'), 'multipart/form-data')).toEqual({});
    expect(
      parseMultipartJson(
        Buffer.from(`--b\r\nContent-Type: application/json\r\n\r\n{broken\r\n--b--`),
        'multipart/form-data; boundary=b',
      ),
    ).toEqual({});
  });
});

describe('XML push body (EventNotificationAlert)', () => {
  it('reads the AccessControllerEvent leaf fields with numeric codes', () => {
    const xml = `<?xml version="1.0"?><EventNotificationAlert><ipAddress>192.168.1.5</ipAddress>
      <dateTime>2026-12-09T08:00:00+03:00</dateTime><eventType>AccessControllerEvent</eventType>
      <AccessControllerEvent><majorEventType>5</majorEventType><subEventType>76</subEventType>
      <employeeNoString>0007</employeeNoString><serialNo>12</serialNo></AccessControllerEvent>
      </EventNotificationAlert>`;
    expect(parseHikvisionXml(xml)).toEqual({
      ipAddress: '192.168.1.5',
      dateTime: '2026-12-09T08:00:00+03:00',
      eventType: 'AccessControllerEvent',
      AccessControllerEvent: {
        majorEventType: 5,
        subEventType: 76,
        employeeNoString: '0007', // stays a string (leading zeros matter)
        serialNo: 12,
      },
    });
  });

  it('returns null for non-XML', () => {
    expect(parseHikvisionXml('not xml')).toBeNull();
  });
});

describe('parser registration', () => {
  it('registers multipart and XML parsers', () => {
    const types: unknown[] = [];
    registerHikvisionPushParsers({ addContentTypeParser: (t) => void types.push(t) });
    expect(types).toEqual(['multipart/form-data', ['application/xml', 'text/xml']]);
  });
});

describe('push base URLs', () => {
  const nics = {
    lo: [{ family: 'IPv4', internal: true, address: '127.0.0.1' }],
    eth0: [
      { family: 'IPv4', internal: false, address: '192.168.100.10' },
      { family: 'IPv6', internal: false, address: 'fe80::1' },
    ],
  } as never;

  it('suggests LAN IPv4 addresses on the API port', () => {
    expect(pushBaseUrls({ PORT: '4000' }, nics)).toEqual(['http://192.168.100.10:4000']);
  });

  it('DEVICE_PUSH_BASE_URL wins (invalid entries dropped)', () => {
    expect(
      pushBaseUrls({ DEVICE_PUSH_BASE_URL: 'https://push.example.com/, bad value' }, nics),
    ).toEqual(['https://push.example.com']);
  });
});
