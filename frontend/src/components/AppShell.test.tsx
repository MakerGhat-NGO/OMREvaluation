// The frame around the screens: the account menu is where an admin finds the activity log, and where
// anyone signs out. The activity log must never be offered to a teacher.
import { fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { User } from '../lib/api';
import AppShell, { ACTIVITY_PATH, SIGN_OUT_URL } from './AppShell';

const person = (role: User['role']): User => ({
  id: 'u1', email: `${role}@example.org`, name: role === 'admin' ? 'Test Admin' : 'Test Teacher', role,
  status: 'approved', created_at: '2026-12-01T10:00:00+00:00', approved_by: null,
});

const show = (user: User, at = '/evaluate') => render(
  <MemoryRouter initialEntries={[at]}>
    <AppShell user={user}>
      <Routes>
        <Route path="*" element={<p>A page</p>} />
      </Routes>
    </AppShell>
  </MemoryRouter>,
);

const openMenu = (user: User) => fireEvent.click(screen.getByRole('button', { name: `Account: ${user.name}` }));

test('an admin finds the activity log in the account menu', () => {
  const admin = person('admin');
  show(admin);
  expect(screen.queryByRole('link', { name: 'Activity log' })).not.toBeInTheDocument();
  openMenu(admin);
  const link = screen.getByRole('link', { name: 'Activity log' });
  expect(link).toHaveAttribute('href', ACTIVITY_PATH);
  expect(link).toHaveFocus();
});

test('a teacher is not offered the activity log, in the menu or among the tabs', () => {
  const teacher = person('teacher');
  show(teacher);
  openMenu(teacher);
  expect(screen.queryByRole('link', { name: /activity/i })).not.toBeInTheDocument();
  expect(screen.getByRole('link', { name: 'Sign out' })).toHaveFocus();
});

test('choosing the activity log closes the menu and names the page', () => {
  const admin = person('admin');
  show(admin, ACTIVITY_PATH);
  expect(document.title).toBe('Activity log · OMR Tool');
  openMenu(admin);
  fireEvent.click(screen.getByRole('link', { name: 'Activity log' }));
  expect(screen.queryByRole('link', { name: 'Sign out' })).not.toBeInTheDocument();
});

test('choosing the activity log with the keyboard leaves the focus at the start of the page, not on nothing', () => {
  const admin = person('admin');
  show(admin);
  openMenu(admin);
  const link = screen.getByRole('link', { name: 'Activity log' });
  expect(link).toHaveFocus();
  fireEvent.click(link);
  expect(screen.getByRole('main')).toHaveFocus();
});

test.each(['/activity', '/activity/'])('the page is named for the activity log at %s', address => {
  show(person('admin'), address);
  expect(document.title).toBe('Activity log · OMR Tool');
});

test('the account button is named for what it does, because its words are the person’s own name', () => {
  const admin = person('admin');
  show(admin);
  expect(screen.getByRole('button', { name: `Account: ${admin.name}` })).toHaveAttribute('data-track', 'account_menu');
});

test('Sign out is marked so the activity log can record it before the page is left', () => {
  const admin = person('admin');
  show(admin);
  openMenu(admin);
  const link = screen.getByRole('link', { name: 'Sign out' });
  expect(link).toHaveAttribute('href', SIGN_OUT_URL);
  expect(link).toHaveAttribute('data-track', 'sign_out');
});
