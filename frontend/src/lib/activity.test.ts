// The activity log in the browser: what a click records, and how the events are queued and sent to
// POST /api/activity (docs/ACTIVITY_LOG.md). Time is faked and fetch is a mock: nothing reaches a server.
import { fireEvent } from '@testing-library/react';
import {
  clickInfo, flushActivity, PRIVATE_LABEL, resetActivityForTests, startTracking, trackPageView,
} from './activity';

/** A reply as fetch gives it, with only the parts lib/activity.ts reads. */
const reply = (status: number, type: ResponseType = 'basic') =>
  ({ type, status, ok: status >= 200 && status < 300 }) as unknown as Response;

let fetchMock: jest.Mock;

beforeEach(() => {
  jest.useFakeTimers();
  jest.setSystemTime(new Date('2026-12-15T10:00:00Z'));
  window.sessionStorage.clear();
  window.history.pushState({}, '', '/batches');
  document.body.innerHTML = '';
  resetActivityForTests();
  fetchMock = jest.fn().mockResolvedValue(reply(200));
  global.fetch = fetchMock as unknown as typeof fetch;
});

afterEach(() => {
  resetActivityForTests();
  jest.restoreAllMocks();
  jest.useRealTimers();
  delete (document as { visibilityState?: unknown }).visibilityState;
});

const page = (html: string) => {
  document.body.innerHTML = html;
};
// The page under test is raw DOM, for a function that walks the DOM: these tests reach into it directly.
// eslint-disable-next-line testing-library/no-node-access
const $ = <T extends Element = HTMLElement>(selector: string) => document.querySelector(selector) as T;
/** Lets the answers of the mocked fetch be taken in (they come as promises). */
const settle = async () => {
  for (let i = 0; i < 10; i++) await Promise.resolve();
};
const bodyOf = (call: number) => JSON.parse(fetchMock.mock.calls[call][1].body);
/** Every event of every request so far, in order. */
const allEvents = () => fetchMock.mock.calls.flatMap(call => JSON.parse(call[1].body).events);
const setVisibility = (state: 'visible' | 'hidden') => {
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => state });
};

describe('clickInfo: what a click records', () => {
  test('a button gives its words', () => {
    page('<button type="button">Approve</button>');
    expect(clickInfo($('button'))).toEqual({ label: 'Approve', key: '', tag: 'button' });
  });

  test('a link gives its words; a link with no address is not a control, unless its role says it is', () => {
    page('<a href="#results">All results</a><a id="bare">Not a link</a><a id="role" role="button">Press</a>');
    expect(clickInfo($('a'))).toEqual({ label: 'All results', key: '', tag: 'a' });
    expect(clickInfo($('#bare'))).toBeNull();
    expect(clickInfo($('#role'))).toEqual({ label: 'Press', key: '', tag: 'a' });
  });

  test('a summary is a control', () => {
    page('<details><summary>More about this sheet</summary><p>Text</p></details>');
    expect(clickInfo($('summary'))).toEqual({ label: 'More about this sheet', key: '', tag: 'summary' });
  });

  test('words hidden from screen readers are left out, and white space is collapsed', () => {
    page(`<button>
      <svg aria-hidden="true"><title>Icon</title></svg>
      Approve
      <span class="sr-only"> for ZPPS Example</span>
      <span aria-hidden="true">✓</span>
      all
    </button>`);
    expect(clickInfo($('button'))?.label).toBe('Approve all');
  });

  test('two boxes side by side keep their words apart', () => {
    page('<button><span>Chosen</span><span>3 files</span></button>');
    expect(clickInfo($('button'))?.label).toBe('Chosen 3 files');
  });

  test('a button with no words gives its aria-label, else its title, else nothing', () => {
    page(`<button id="a" aria-label="Zoom in" title="Bigger"><svg aria-hidden="true"></svg></button>
      <button id="b" title="Bigger"></button>
      <button id="c"><svg aria-hidden="true"></svg></button>`);
    expect(clickInfo($('#a'))?.label).toBe('Zoom in');
    expect(clickInfo($('#b'))?.label).toBe('Bigger');
    expect(clickInfo($('#c'))).toEqual({ label: '', key: '', tag: 'button' });
  });

  test('words win over the aria-label', () => {
    page('<button aria-label="Edit Endline">Edit</button>');
    expect(clickInfo($('button'))?.label).toBe('Edit');
  });

  test.each(['button', 'link', 'tab', 'menuitem', 'option', 'checkbox', 'radio', 'switch'])('an element with the role %s is a control', role => {
    page(`<div role="${role}"><span>Words</span></div>`);
    expect(clickInfo($('div'))).toEqual({ label: 'Words', key: '', tag: 'div' });
  });

  test('other roles are not controls', () => {
    page('<div role="tablist"><span>Words</span></div><div role="group"><span>More</span></div>');
    expect(clickInfo($('[role=tablist] span'))).toBeNull();
    expect(clickInfo($('[role=group] span'))).toBeNull();
  });

  test('a click on a child of the control gives the control', () => {
    page('<button><span class="icon"><b id="inner">Save</b></span></button>');
    expect(clickInfo($('#inner'))).toEqual({ label: 'Save', key: '', tag: 'button' });
    page('<button><svg id="icon" aria-hidden="true"><path id="path"></path></svg> Save</button>');
    expect(clickInfo($('#path'))?.label).toBe('Save');
  });

  test('a text node counts as the element around it', () => {
    page('<button>Save</button>');
    // eslint-disable-next-line testing-library/no-node-access
    expect(clickInfo($('button').firstChild)?.tag).toBe('button');
  });

  test('buttons made of an input say their value, a box to tick says its label', () => {
    page(`<input id="s" type="submit" value="Send it back"><input id="r" type="reset"><input id="b" type="BUTTON" value="Go">
      <label><input id="c" type="checkbox"> These sheets have no roll number</label>
      <input id="d" type="radio" aria-label="Male">`);
    expect(clickInfo($('#s'))).toEqual({ label: 'Send it back', key: '', tag: 'input' });
    expect(clickInfo($('#r'))?.label).toBe('');
    expect(clickInfo($('#b'))?.label).toBe('Go');
    expect(clickInfo($('#c'))?.label).toBe('These sheets have no roll number');
    expect(clickInfo($('#d'))?.label).toBe('Male');
  });

  test('a long label is cut to 80 characters, ending with …', () => {
    page(`<button id="long">${'x'.repeat(100)}</button><button id="exact">${'y'.repeat(80)}</button>`);
    expect(clickInfo($('#long'))?.label).toBe(`${'x'.repeat(79)}…`);
    expect(clickInfo($('#exact'))?.label).toBe('y'.repeat(80));
  });

  test('a cut never leaves half of an emoji', () => {
    // 78 letters, then a character of two code units: the cut falls in the middle of it.
    page(`<button>${'a'.repeat(78)}😀 end</button>`);
    const label = clickInfo($('button'))?.label ?? '';
    expect(label).toBe(`${'a'.repeat(78)}…`);
    expect(() => encodeURIComponent(label)).not.toThrow();
  });

  test('data-private gives (hidden) and no key, from the control or from any parent', () => {
    page(`<ul data-private><li><button id="row" data-track="open">Test Student</button></li></ul>
      <button id="own" data-private>Test Student</button>
      <div data-private><div data-track="deep"><a id="link" href="#x"><span id="in">Test Student</span></a></div></div>`);
    expect(clickInfo($('#row'))).toEqual({ label: PRIVATE_LABEL, key: '', tag: 'button' });
    expect(clickInfo($('#own'))).toEqual({ label: '(hidden)', key: '', tag: 'button' });
    expect(clickInfo($('#in'))).toEqual({ label: '(hidden)', key: '', tag: 'a' });
  });

  test('the words of a data-private part inside a control are left out of its label', () => {
    page('<a href="#x">Open <span data-private>Test Student</span></a>');
    expect(clickInfo($('a'))).toEqual({ label: 'Open', key: '', tag: 'a' });
  });

  test('a control with no words, no aria-label and no title is told by its data-track name', () => {
    page(`<button id="zoom" data-track="zoom_in"><svg aria-hidden="true"></svg></button>
      <button id="named" data-track="outer" aria-label="Zoom in"><svg aria-hidden="true"></svg></button>
      <button id="bare"><svg aria-hidden="true"></svg></button>`);
    expect(clickInfo($('#zoom'))).toEqual({ label: 'zoom_in', key: 'zoom_in', tag: 'button' });
    expect(clickInfo($('#named'))).toEqual({ label: 'Zoom in', key: 'outer', tag: 'button' });
    expect(clickInfo($('#bare'))).toEqual({ label: '', key: '', tag: 'button' });
  });

  test('data-track gives the key, from the control or from the nearest parent that has one', () => {
    page(`<a id="own" href="#x" data-track="sign_out">Sign out</a>
      <nav data-track="outer"><div data-track="inner"><button id="deep">Save</button></div></nav>
      <button id="none">Save</button>`);
    expect(clickInfo($('#own'))).toEqual({ label: 'Sign out', key: 'sign_out', tag: 'a' });
    expect(clickInfo($('#deep'))).toEqual({ label: 'Save', key: 'inner', tag: 'button' });
    expect(clickInfo($('#none'))?.key).toBe('');
  });

  test('a text box, number box, text area, drop-down and editable field are not controls', () => {
    page(`<input id="text" type="text"><input id="plain"><input id="search" type="search"><input id="number" type="number">
      <input id="file" type="file"><textarea id="area">Notes</textarea>
      <select id="pick"><option id="opt">A</option></select>
      <div id="edit" contenteditable="true">Typed</div><div id="edit2" contenteditable="">Typed</div>`);
    ['#text', '#plain', '#search', '#number', '#file', '#area', '#pick', '#opt', '#edit', '#edit2'].forEach(id => {
      expect(clickInfo($(id))).toBeNull();
    });
  });

  test("the app's own drop-downs are not controls either: not the box, not its choices, not an Add row", () => {
    page(`<button id="box" type="button" role="combobox" aria-expanded="true">Fellow One (23 students)</button>
      <span id="list" role="listbox"><span id="choice" role="option">Lotus Primary</span>
      <li id="add" role="option"><span id="addtext">Add “Quillfeather” as a new school</span></li></span>
      <input id="typed" role="combobox" type="text"><button id="show" type="button" aria-label="Show the list of schools"></button>`);
    ['#box', '#choice', '#list', '#add', '#addtext', '#typed'].forEach(id => expect(clickInfo($(id))).toBeNull());
    // The fixed-words button beside a box is still a button.
    expect(clickInfo($('#show'))).toEqual({ label: 'Show the list of schools', key: '', tag: 'button' });
  });

  test('nor is anything inside them, even a control', () => {
    page(`<div contenteditable="true"><a id="link" href="#x">Typed link</a></div>
      <div contenteditable="plaintext-only"><button id="btn">Typed</button></div>
      <div role="button" id="wrap"><input id="in" type="text"></div>
      <div contenteditable="false"><button id="fine">Save</button></div>`);
    expect(clickInfo($('#link'))).toBeNull();
    expect(clickInfo($('#btn'))).toBeNull();
    expect(clickInfo($('#in'))).toBeNull();
    // Not editable after all.
    expect(clickInfo($('#fine'))?.label).toBe('Save');
  });

  test('a plain area, the page itself and nothing give null', () => {
    page('<div id="plain"><p id="para">Some text</p></div>');
    expect(clickInfo($('#plain'))).toBeNull();
    // eslint-disable-next-line testing-library/no-node-access
    expect(clickInfo($('#para').firstChild)).toBeNull();
    expect(clickInfo(document)).toBeNull();
    expect(clickInfo(window)).toBeNull();
    expect(clickInfo(null)).toBeNull();
  });
});

describe('what is sent', () => {
  test('the body has the session id and each event with how long ago it happened', async () => {
    startTracking();
    page('<button>Approve</button>');
    trackPageView('/batches/9f3a');
    jest.advanceTimersByTime(300);
    fireEvent.click($('button'));
    jest.advanceTimersByTime(200);
    await flushActivity();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0][0]).toBe('/api/activity');
    expect(bodyOf(0)).toEqual({
      session_id: expect.stringMatching(/^[a-z0-9]{12}$/),
      events: [
        { type: 'page_view', path: '/batches/9f3a', label: '', key: '', tag: '', ago_ms: 500 },
        { type: 'click', path: '/batches', label: 'Approve', key: '', tag: 'button', ago_ms: 200 },
      ],
    });
  });

  test('a request is a keepalive POST of JSON with the same-origin sign-in and no redirects', async () => {
    trackPageView('/batches');
    await flushActivity();
    expect(fetchMock).toHaveBeenCalledWith('/api/activity', {
      method: 'POST',
      headers: { 'X-Requested-With': 'XMLHttpRequest', 'Content-Type': 'application/json' },
      body: expect.any(String),
      credentials: 'same-origin',
      redirect: 'manual',
      keepalive: true,
    });
  });

  test('nothing is sent when nothing waits', async () => {
    await flushActivity();
    jest.advanceTimersByTime(60000);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  test('a click is kept with the address of that moment, without its query string or hash', async () => {
    startTracking();
    page('<button>Open</button>');
    window.history.pushState({}, '', '/batches/b1?sheet=s2&q=Test%20Student#top');
    fireEvent.click($('button'));
    await flushActivity();
    expect(allEvents().map(e => e.path)).toEqual(['/batches/b1']);
  });

  test('a page view keeps the path only', async () => {
    trackPageView('/data?q=Test%20Student#top');
    await flushActivity();
    expect(bodyOf(0).events).toEqual([expect.objectContaining({ type: 'page_view', path: '/data' })]);
  });

  test('ago_ms is never negative, even when the clock was set back', async () => {
    trackPageView('/batches');
    jest.setSystemTime(new Date('2026-12-15T09:00:00Z'));
    await flushActivity();
    expect(bodyOf(0).events[0].ago_ms).toBe(0);
  });
});

describe('when it is sent', () => {
  beforeEach(() => {
    startTracking();
    page('<button>Save</button>');
  });

  test('20 waiting events are sent at once', () => {
    for (let i = 0; i < 19; i++) fireEvent.click($('button'));
    expect(fetchMock).not.toHaveBeenCalled();
    fireEvent.click($('button'));
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(bodyOf(0).events).toHaveLength(20);
    // The wait is over: the 5 second timer has nothing left to send.
    jest.advanceTimersByTime(10000);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  test('one event is sent 5 seconds after it was queued', () => {
    fireEvent.click($('button'));
    jest.advanceTimersByTime(4999);
    expect(fetchMock).not.toHaveBeenCalled();
    jest.advanceTimersByTime(1);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(bodyOf(0).events).toHaveLength(1);
    jest.advanceTimersByTime(60000);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  test('the 5 seconds count from the first waiting event, not from the last', () => {
    fireEvent.click($('button'));
    jest.advanceTimersByTime(3000);
    fireEvent.click($('button'));
    jest.advanceTimersByTime(1999);
    expect(fetchMock).not.toHaveBeenCalled();
    jest.advanceTimersByTime(1);
    expect(bodyOf(0).events).toHaveLength(2);
    expect(bodyOf(0).events.map((e: { ago_ms: number }) => e.ago_ms)).toEqual([5000, 2000]);
  });

  test('a tab that becomes hidden sends what waits; one that is shown does not', () => {
    fireEvent.click($('button'));
    setVisibility('visible');
    document.dispatchEvent(new Event('visibilitychange'));
    expect(fetchMock).not.toHaveBeenCalled();
    setVisibility('hidden');
    document.dispatchEvent(new Event('visibilitychange'));
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(bodyOf(0).events).toHaveLength(1);
  });

  test('a page that is closed sends what waits', () => {
    fireEvent.click($('button'));
    window.dispatchEvent(new Event('pagehide'));
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0][1].keepalive).toBe(true);
  });

  test('Sign out is sent as logout, together with what waits, before the page can leave', () => {
    page('<a href="#out" data-track="sign_out"><svg aria-hidden="true"></svg> Sign out</a>');
    trackPageView('/batches');
    fireEvent.click($('a'));
    // Not after a pause: the request is on its way when the click returns.
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0][1].keepalive).toBe(true);
    expect(bodyOf(0).events).toEqual([
      expect.objectContaining({ type: 'page_view', path: '/batches' }),
      { type: 'logout', path: '/batches', label: 'Sign out', key: 'sign_out', tag: 'a', ago_ms: 0 },
    ]);
  });

  test('Sign out is never lost to the click limit', () => {
    for (let i = 0; i < 30; i++) fireEvent.click($('button'));
    page('<a href="#out" data-track="sign_out">Sign out</a>');
    fireEvent.click($('a'));
    const sentEvents = allEvents();
    expect(sentEvents[sentEvents.length - 1]).toMatchObject({ type: 'logout', key: 'sign_out' });
  });

  test('the events of several requests all start in the same turn, 50 at a time', async () => {
    // Retried events pile up while the network is down; one flush then needs more than one request.
    const down: Array<(e: Error) => void> = [];
    fetchMock.mockImplementation(() => new Promise((_, reject) => down.push(reject)));
    for (let i = 0; i < 60; i++) trackPageView(`/p${i}`);
    expect(fetchMock).toHaveBeenCalledTimes(3);
    down.forEach(fail => fail(new TypeError('offline')));
    await settle();
    fetchMock.mockReset();
    fetchMock.mockResolvedValue(reply(200));
    await flushActivity();
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(bodyOf(0).events).toHaveLength(50);
    expect(bodyOf(1).events).toHaveLength(10);
  });
});

describe('what the tracker does with clicks', () => {
  beforeEach(() => {
    startTracking();
  });

  test('a click on a control is recorded, one in a box where someone types is not', async () => {
    page('<input id="box" type="text" value="Test Student"><textarea id="area"></textarea><div id="plain">Text</div><button>Save</button>');
    ['#box', '#area', '#plain'].forEach(id => fireEvent.click($(id)));
    fireEvent.click($('button'));
    await flushActivity();
    expect(allEvents()).toEqual([expect.objectContaining({ type: 'click', label: 'Save', tag: 'button' })]);
  });

  test('a click inside data-private is recorded as (hidden), with no key', async () => {
    page('<ul data-private><li><button data-track="open">Test Student</button></li></ul>');
    fireEvent.click($('button'));
    await flushActivity();
    expect(allEvents()).toEqual([{ type: 'click', path: '/batches', label: '(hidden)', key: '', tag: 'button', ago_ms: 0 }]);
    expect(JSON.stringify(allEvents())).not.toContain('Student');
  });

  test('a click is never prevented or stopped, and the listener is a passive capture one on the document', () => {
    resetActivityForTests();
    const add = jest.spyOn(document, 'addEventListener');
    startTracking();
    expect(add).toHaveBeenCalledWith('click', expect.any(Function), { capture: true, passive: true });

    page('<div><button>Approve</button></div>');
    const reached = jest.fn();
    $('button').addEventListener('click', reached);
    const event = new MouseEvent('click', { bubbles: true, cancelable: true });
    const prevent = jest.spyOn(event, 'preventDefault');
    const stop = jest.spyOn(event, 'stopPropagation');
    const stopNow = jest.spyOn(event, 'stopImmediatePropagation');
    $('button').dispatchEvent(event);
    expect(prevent).not.toHaveBeenCalled();
    expect(stop).not.toHaveBeenCalled();
    expect(stopNow).not.toHaveBeenCalled();
    expect(event.defaultPrevented).toBe(false);
    expect(reached).toHaveBeenCalledTimes(1);
  });

  test('starting twice does not record a click twice', async () => {
    startTracking();
    page('<button>Save</button>');
    fireEvent.click($('button'));
    await flushActivity();
    expect(allEvents()).toHaveLength(1);
  });

  test('the function it gives back removes every listener', async () => {
    page('<button>Save</button>');
    const stopIt = startTracking();
    fireEvent.click($('button'));
    stopIt();
    fireEvent.click($('button'));
    setVisibility('hidden');
    document.dispatchEvent(new Event('visibilitychange'));
    window.dispatchEvent(new Event('pagehide'));
    // Nothing was sent by the tab being hidden, and the click after stopping was not kept.
    expect(fetchMock).not.toHaveBeenCalled();
    await flushActivity();
    expect(allEvents()).toHaveLength(1);
  });

  test('an old stop function does not stop a newer start', async () => {
    page('<button>Save</button>');
    const first = startTracking();
    startTracking();
    first();
    fireEvent.click($('button'));
    await flushActivity();
    expect(allEvents()).toHaveLength(1);
  });
});

describe('limits', () => {
  test('at most 30 clicks in any 10 seconds are kept', async () => {
    startTracking();
    page('<button>Save</button>');
    for (let i = 0; i < 40; i++) fireEvent.click($('button'));
    jest.advanceTimersByTime(9999);
    fireEvent.click($('button'));
    // 10 seconds after the first click, room is made again.
    jest.advanceTimersByTime(1);
    fireEvent.click($('button'));
    await flushActivity();
    expect(allEvents()).toHaveLength(31);
  });

  test('a clock set back does not shut the clicks out', async () => {
    startTracking();
    page('<button>Save</button>');
    for (let i = 0; i < 30; i++) fireEvent.click($('button'));
    jest.setSystemTime(new Date('2026-12-15T08:00:00Z'));
    fireEvent.click($('button'));
    await flushActivity();
    expect(allEvents()).toHaveLength(31);
  });

  test('the same screen twice within a second is one view', async () => {
    trackPageView('/batches');
    trackPageView('/batches');
    jest.advanceTimersByTime(999);
    trackPageView('/batches');
    await flushActivity();
    expect(allEvents()).toHaveLength(1);

    jest.advanceTimersByTime(1);
    trackPageView('/batches');
    // Another screen is a view at once.
    trackPageView('/data');
    await flushActivity();
    expect(allEvents().map(e => e.path)).toEqual(['/batches', '/batches', '/data']);
  });

  test('a queue holds 200 events, and the oldest are dropped first', async () => {
    // The network is down and answers late: 12 requests of 20 are out, 10 events wait, and then all
    // 240 come back to the queue at once.
    const down: Array<(e: Error) => void> = [];
    fetchMock.mockImplementation(() => new Promise((_, reject) => down.push(reject)));
    for (let i = 0; i < 250; i++) trackPageView(`/p${i}`);
    expect(fetchMock).toHaveBeenCalledTimes(12);
    down.forEach(fail => fail(new TypeError('offline')));
    await settle();

    fetchMock.mockReset();
    fetchMock.mockResolvedValue(reply(200));
    await flushActivity();
    const paths = allEvents().map(e => e.path);
    expect(paths).toHaveLength(200);
    expect(paths[0]).toBe('/p50');
    expect(paths[199]).toBe('/p249');
    // The server takes 50 events in a request.
    fetchMock.mock.calls.forEach((_, i) => expect(bodyOf(i).events.length).toBeLessThanOrEqual(50));
  });
});

describe('the session id', () => {
  test('12 letters and digits, made once for the tab and kept in sessionStorage', async () => {
    trackPageView('/a');
    await flushActivity();
    const first = bodyOf(0).session_id;
    expect(first).toMatch(/^[a-z0-9]{12}$/);
    expect(window.sessionStorage.getItem('omr-activity-sid')).toBe(first);

    trackPageView('/b');
    await flushActivity();
    expect(bodyOf(1).session_id).toBe(first);

    // The page is loaded again in the same tab: nothing in memory, the id is still there.
    resetActivityForTests();
    trackPageView('/c');
    await flushActivity();
    expect(bodyOf(2).session_id).toBe(first);
  });

  test('another tab has an id of its own', async () => {
    trackPageView('/a');
    await flushActivity();
    window.sessionStorage.clear();
    resetActivityForTests();
    trackPageView('/b');
    await flushActivity();
    expect(bodyOf(1).session_id).not.toBe(bodyOf(0).session_id);
  });

  test('storage that throws gives an id for this page load only', async () => {
    jest.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('blocked');
    });
    jest.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('blocked');
    });
    trackPageView('/a');
    await flushActivity();
    trackPageView('/b');
    await flushActivity();
    expect(bodyOf(0).session_id).toMatch(/^[a-z0-9]{12}$/);
    expect(bodyOf(1).session_id).toBe(bodyOf(0).session_id);
  });
});

describe('when the answer is not good', () => {
  const nowAndLater = async () => {
    trackPageView('/batches');
    await flushActivity();
    const first = fetchMock.mock.calls.length;
    // Whatever is tried again goes with the next flush, 5 seconds later.
    jest.advanceTimersByTime(5000);
    await settle();
    const second = fetchMock.mock.calls.length;
    jest.advanceTimersByTime(60000);
    await settle();
    return [first, second, fetchMock.mock.calls.length];
  };

  test('a network error is tried again once, then dropped', async () => {
    fetchMock.mockRejectedValue(new TypeError('Failed to fetch'));
    expect(await nowAndLater()).toEqual([1, 2, 2]);
    expect(bodyOf(1).events).toEqual([{ type: 'page_view', path: '/batches', label: '', key: '', tag: '', ago_ms: 5000 }]);
  });

  test.each([500, 502, 503])('a %i is tried again once, then dropped', async status => {
    fetchMock.mockResolvedValue(reply(status));
    expect(await nowAndLater()).toEqual([1, 2, 2]);
  });

  test('a 500 and then a good answer is sent twice in all', async () => {
    fetchMock.mockResolvedValueOnce(reply(500)).mockResolvedValue(reply(200));
    expect(await nowAndLater()).toEqual([1, 2, 2]);
  });

  test.each([400, 401, 403, 404, 413, 429])('a %i is dropped, never tried again', async status => {
    fetchMock.mockResolvedValue(reply(status));
    expect(await nowAndLater()).toEqual([1, 1, 1]);
  });

  test('a redirect to the sign-in page (the person is signed out) is dropped', async () => {
    fetchMock.mockResolvedValue(reply(0, 'opaqueredirect'));
    expect(await nowAndLater()).toEqual([1, 1, 1]);
  });

  test('events that were sent once go back in front of the newer ones, in their own order', async () => {
    let fail: (e: Error) => void = () => undefined;
    fetchMock.mockImplementationOnce(() => new Promise((_, reject) => {
      fail = reject;
    }));
    trackPageView('/first');
    trackPageView('/second');
    const sending = flushActivity();
    // A newer one waits while the first request is out.
    trackPageView('/third');
    fail(new TypeError('Failed to fetch'));
    await sending;
    await flushActivity();
    expect(bodyOf(1).events.map((e: { path: string }) => e.path)).toEqual(['/first', '/second', '/third']);
  });
});

describe('nothing ever throws', () => {
  test('when fetch is missing', async () => {
    (global as { fetch?: unknown }).fetch = undefined;
    startTracking();
    page('<button>Save</button>');
    expect(() => {
      trackPageView('/batches');
      fireEvent.click($('button'));
      window.dispatchEvent(new Event('pagehide'));
    }).not.toThrow();
    await expect(flushActivity()).resolves.toBeUndefined();
    // It counted as a try: after the second the events are given up, even when fetch comes back.
    await settle();
    jest.advanceTimersByTime(5000);
    await settle();
    global.fetch = fetchMock as unknown as typeof fetch;
    jest.advanceTimersByTime(60000);
    await settle();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  test('when fetch throws or rejects', async () => {
    startTracking();
    page('<button>Save</button>');
    fetchMock.mockImplementation(() => {
      throw new Error('boom');
    });
    expect(() => {
      trackPageView('/batches');
      fireEvent.click($('button'));
    }).not.toThrow();
    await expect(flushActivity()).resolves.toBeUndefined();

    fetchMock.mockRejectedValue(new Error('refused'));
    trackPageView('/data');
    await expect(flushActivity()).resolves.toBeUndefined();
  });

  test('when fetch gives back nothing', async () => {
    fetchMock.mockReturnValue(undefined);
    trackPageView('/batches');
    await expect(flushActivity()).resolves.toBeUndefined();
  });

  test('when there is no window at all (rendering on a server)', async () => {
    const win = jest.spyOn(global, 'window', 'get').mockReturnValue(undefined as unknown as Window & typeof globalThis);
    try {
      expect(() => {
        trackPageView('/batches');
        startTracking()();
      }).not.toThrow();
      expect(clickInfo(null)).toBeNull();
      await expect(flushActivity()).resolves.toBeUndefined();
    } finally {
      win.mockRestore();
    }
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
