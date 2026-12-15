// The first screen a teacher sees when the tool cannot open: the reason must be in plain words.
import { render, screen, waitFor } from '@testing-library/react';
import App from './App';

// pdf.js does not run in the test browser, and no page here reads a file.
jest.mock('./lib/pages', () => ({
  isSupported: () => true,
  countPages: jest.fn(),
  pagesOf: jest.fn(),
}));

/** A reply as fetch gives it, with only the parts lib/api.ts reads. */
const reply = (status: number, text: string, type: ResponseType = 'basic') => Promise.resolve({
  type, status, ok: status >= 200 && status < 300, statusText: '', text: () => Promise.resolve(text),
} as Response);

const answerMeWith = (answer: () => Promise<Response>) => {
  global.fetch = jest.fn(answer) as unknown as typeof fetch;
};

test('a lost connection is said in plain words, not in the browser’s', async () => {
  answerMeWith(() => Promise.reject(new TypeError('Failed to fetch')));
  render(<App />);
  expect(await screen.findByText('The internet connection was lost.')).toBeInTheDocument();
  expect(screen.getByRole('heading', { name: 'The OMR Tool could not open' })).toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Try again' })).toBeInTheDocument();
  expect(screen.queryByText(/Failed to fetch/)).not.toBeInTheDocument();
});

test.each([
  ['a gateway page while the server restarts', 502, '<html><body>Bad Gateway</body></html>'],
  ['the server’s own unexpected error', 500, JSON.stringify({ error: "unexpected error: KeyError: 'email'" })],
])('%s says the server had a problem', async (_, status, text) => {
  answerMeWith(() => reply(status, text));
  render(<App />);
  expect(await screen.findByText('The server had a problem. Try again in a minute.')).toBeInTheDocument();
  expect(screen.queryByText(/Bad Gateway|request failed|KeyError/)).not.toBeInTheDocument();
});

test('a sign-in that has run out goes to the sign-in page, which brings the teacher back to the same screen', async () => {
  const realLocation = window.location;
  // jsdom cannot leave the page, so the address the app goes to is kept instead.
  delete (window as { location?: Location }).location;
  window.location = { pathname: '/batches', search: '?test=t1', href: 'http://localhost/batches?test=t1' } as Location;
  try {
    // App Service answers an expired sign-in with a redirect to the Microsoft sign-in page; fetch does not follow it.
    answerMeWith(() => reply(0, '', 'opaqueredirect'));
    render(<App />);
    await waitFor(() => expect(window.location.href).toBe('/.auth/login/aad?post_login_redirect_uri=%2Fbatches%3Ftest%3Dt1'));
    expect(screen.queryByText('The OMR Tool could not open')).not.toBeInTheDocument();
  } finally {
    window.location = realLocation;
  }
});

test('the server’s own sentence starts with a capital and ends with a full stop', async () => {
  answerMeWith(() => reply(503, JSON.stringify({
    error: 'the database is starting up or unavailable, please try again in a minute',
  })));
  render(<App />);
  expect(await screen.findByText('The database is starting up or unavailable, please try again in a minute.'))
    .toBeInTheDocument();
});

// ---- who may open the activity log -------------------------------------------------------------------------------
// The wiring in App.tsx: the page is for admins only, a teacher who types its address is sent on to Check sheets, and
// nobody who is waiting for approval is tracked. (The server refuses the page's questions to a teacher as well.)

const personAs = (role: 'admin' | 'teacher', status = 'approved') => ({
  signed_in: true,
  user: {
    id: 'u1', email: `${role}@example.org`, name: role === 'admin' ? 'Test Admin' : 'Test Teacher', role, status, created_at: '',
    approved_by: null,
  },
  sheet: { question_count: 50, field_labels: [] },
  features: { ignite: true },
});

/** A server that knows one signed-in person and answers every list with an empty one. */
function serverFor(me: unknown) {
  const mock = jest.fn((url: RequestInfo | URL, init?: RequestInit) => {
    const path = String(url);
    if (path === '/api/me') return reply(200, JSON.stringify(me));
    if (path === '/api/activity' && init?.method === 'POST') return reply(200, JSON.stringify({ saved: 0, ignored: 0 }));
    if (path.startsWith('/api/activity?')) {
      return reply(200, JSON.stringify({ rows: [], total: 0, counts: {}, types: [], limit: 50, offset: 0 }));
    }
    if (path === '/api/places') return reply(200, JSON.stringify({ places: [], grades: [] }));
    return reply(200, '[]');
  });
  global.fetch = mock as unknown as typeof fetch;
  return mock;
}
const asked = (mock: jest.Mock) => mock.mock.calls.map(call => String(call[0]));

test('an admin who opens /activity sees the activity log', async () => {
  window.history.pushState({}, '', '/activity');
  const mock = serverFor(personAs('admin'));
  render(<App />);
  expect(await screen.findByRole('heading', { name: 'Activity log' })).toBeInTheDocument();
  await waitFor(() => expect(asked(mock).some(url => url.startsWith('/api/activity?'))).toBe(true));
});

test.each(['/activity', '/users', '/data'])('a teacher who types %s lands on Check sheets and is shown nothing of the admin pages', async path => {
  window.history.pushState({}, '', path);
  const mock = serverFor(personAs('teacher'));
  render(<App />);
  expect(await screen.findByRole('heading', { name: 'Check sheets' })).toBeInTheDocument();
  expect(window.location.pathname).toBe('/evaluate');
  expect(screen.queryByRole('heading', { name: 'Activity log' })).toBeNull();
  expect(asked(mock).filter(url => url.startsWith('/api/activity?') || url === '/api/users')).toEqual([]);
});

test('a person waiting for approval is shown the waiting page, and the activity log is sent nothing', async () => {
  window.history.pushState({}, '', '/evaluate');
  const mock = serverFor(personAs('teacher', 'pending'));
  render(<App />);
  expect(await screen.findByRole('heading', { name: 'Your account is waiting for approval' })).toBeInTheDocument();
  expect(asked(mock)).toEqual(['/api/me']);
});
