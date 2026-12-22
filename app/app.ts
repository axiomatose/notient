/**
 * Component: the functions app.contract calls by name (Exact 3)
 * Documentation: documentation/frontend/exact3-data.md
 *
 * Each opens the kept settings, runs its function in data/sources.ts and saves what that changed.
 */
import { Store } from './data/platform';
import { sources } from './data/sources';
import type { Result } from './data/types';

export const grants = `clock`;

async function run<A extends unknown[], R>(source: (args: A, store: Store) => R | Promise<R>, args: A): Promise<R> {
  const store = await Store.open();
  try {
    return await source(args, store);
  } finally {
    await store.finish(); // a rejected login is forgotten even when the read fails
  }
}

export function loadSession(): Promise<Result<'loadSession'>> {
  return run(sources.loadSession, []);
}
export function signIn(email: string, password: string): Promise<Result<'signIn'>> {
  return run(sources.signIn, [email, password]);
}
export function register(email: string, password: string, name: string): Promise<Result<'register'>> {
  return run(sources.register, [email, password, name]);
}
export function loadAuthOptions(): Promise<Result<'loadAuthOptions'>> {
  return run(sources.loadAuthOptions, []);
}
export function checkServer(a0: string, a1: string): Promise<Result<'checkServer'>> {
  return run(sources.checkServer, [a0, a1]);
}
export function loadServer(): Promise<Result<'loadServer'>> {
  return run(sources.loadServer, []);
}
export function saveServer(url: string): Promise<Result<'saveServer'>> {
  return run(sources.saveServer, [url]);
}
export function signOut(): Promise<Result<'signOut'>> {
  return run(sources.signOut, []);
}
export function loadNotes(): Promise<Result<'loadNotes'>> {
  return run(sources.loadNotes, []);
}
export function createNoteDraft(title: string, body: string, folder: string, tags: string[], isPinned: boolean): Promise<Result<'createNoteDraft'>> {
  return run(sources.createNoteDraft, [title, body, folder, tags, isPinned]);
}
export function updateNote(id: string, title: string, body: string, isPinned: boolean, tags: string[], folder: string): Promise<Result<'updateNote'>> {
  return run(sources.updateNote, [id, title, body, isPinned, tags, folder]);
}
export function patchNote(id: string, isPinned: boolean, tags: string[], folder: string): Promise<Result<'patchNote'>> {
  return run(sources.patchNote, [id, isPinned, tags, folder]);
}
export function trashNote(id: string): Promise<Result<'trashNote'>> {
  return run(sources.trashNote, [id]);
}
export function restoreNote(id: string): Promise<Result<'restoreNote'>> {
  return run(sources.restoreNote, [id]);
}
export function deleteNote(id: string): Promise<Result<'deleteNote'>> {
  return run(sources.deleteNote, [id]);
}
export function loadNoteLinks(noteId: string): Promise<Result<'loadNoteLinks'>> {
  return run(sources.loadNoteLinks, [noteId]);
}
export function createShareLink(noteId: string): Promise<Result<'createShareLink'>> {
  return run(sources.createShareLink, [noteId]);
}
export function revokeLink(linkId: string): Promise<Result<'revokeLink'>> {
  return run(sources.revokeLink, [linkId]);
}
export function loadNoteShares(noteId: string): Promise<Result<'loadNoteShares'>> {
  return run(sources.loadNoteShares, [noteId]);
}
export function shareNote(noteId: string, email: string, permission: string): Promise<Result<'shareNote'>> {
  return run(sources.shareNote, [noteId, email, permission]);
}
export function unshareNote(shareId: string): Promise<Result<'unshareNote'>> {
  return run(sources.unshareNote, [shareId]);
}
export function loadShared(): Promise<Result<'loadShared'>> {
  return run(sources.loadShared, []);
}
export function loadPublicNote(slug: string): Promise<Result<'loadPublicNote'>> {
  return run(sources.loadPublicNote, [slug]);
}
export function uploadNoteImages(noteId: string, files: string): Promise<Result<'uploadNoteImages'>> {
  return run(sources.uploadNoteImages, [noteId, files]);
}
export function importNotes(a0: string): Promise<Result<'importNotes'>> {
  return run(sources.importNotes, [a0]);
}
export function exportNotes(kind: string, id: string, folder: string, name: string, vaults: boolean): Promise<Result<'exportNotes'>> {
  return run(sources.exportNotes, [kind, id, folder, name, vaults]);
}
export function loadLists(): Promise<Result<'loadLists'>> {
  return run(sources.loadLists, []);
}
export function highlightCode(body: string): Promise<Result<'highlightCode'>> {
  return run(sources.highlightCode, [body]);
}
export function createList(name: string, folderId: string, icon: string, color: string, grocery: boolean): Promise<Result<'createList'>> {
  return run(sources.createList, [name, folderId, icon, color, grocery]);
}
export function loadTemplates(): Promise<Result<'loadTemplates'>> {
  return run(sources.loadTemplates, []);
}
export function searchAll(q: string): Promise<Result<'searchAll'>> {
  return run(sources.searchAll, [q]);
}
export function makeNoteFolder(name: string, parent: string): Promise<Result<'makeNoteFolder'>> {
  return run(sources.makeNoteFolder, [name, parent]);
}
export function deleteNoteFolder(path: string): Promise<Result<'deleteNoteFolder'>> {
  return run(sources.deleteNoteFolder, [path]);
}
export function saveNoteTemplate(name: string, title: string, body: string): Promise<Result<'saveNoteTemplate'>> {
  return run(sources.saveNoteTemplate, [name, title, body]);
}
export function saveListTemplate(listId: string, name: string): Promise<Result<'saveListTemplate'>> {
  return run(sources.saveListTemplate, [listId, name]);
}
export function deleteTemplate(id: string): Promise<Result<'deleteTemplate'>> {
  return run(sources.deleteTemplate, [id]);
}
export function makeListFromTemplate(name: string, json: string): Promise<Result<'makeListFromTemplate'>> {
  return run(sources.makeListFromTemplate, [name, json]);
}
export function renameUncategorized(id: string, name: string): Promise<Result<'renameUncategorized'>> {
  return run(sources.renameUncategorized, [id, name]);
}
export function loadTasks(listId: string): Promise<Result<'loadTasks'>> {
  return run(sources.loadTasks, [listId]);
}
export function createTask(listId: string, sectionId: string, title: string): Promise<Result<'createTask'>> {
  return run(sources.createTask, [listId, sectionId, title]);
}
export function createTaskFull(listId: string, sectionId: string, title: string, notes: string, url: string, dueDay: string, dueTime: string, reminder: string, recurrence: string, flagged: boolean, priority: number, tags: string[]): Promise<Result<'createTaskFull'>> {
  return run(sources.createTaskFull, [listId, sectionId, title, notes, url, dueDay, dueTime, reminder, recurrence, flagged, priority, tags]);
}
export function updateTask(id: string, title: string, notes: string, url: string, dueDay: string, dueTime: string, reminder: string, recurrence: string, flagged: boolean, priority: number, tags: string[], listId: string, sectionId: string): Promise<Result<'updateTask'>> {
  return run(sources.updateTask, [id, title, notes, url, dueDay, dueTime, reminder, recurrence, flagged, priority, tags, listId, sectionId]);
}
export function setTaskDoneIn(id: string, done: boolean, doneSection: string): Promise<Result<'setTaskDoneIn'>> {
  return run(sources.setTaskDoneIn, [id, done, doneSection]);
}
export function setTaskDone(id: string, done: boolean): Promise<Result<'setTaskDone'>> {
  return run(sources.setTaskDone, [id, done]);
}
export function patchTask(id: string, flagged: boolean, priority: number): Promise<Result<'patchTask'>> {
  return run(sources.patchTask, [id, flagged, priority]);
}
export function moveTask(id: string, listId: string, sectionId: string): Promise<Result<'moveTask'>> {
  return run(sources.moveTask, [id, listId, sectionId]);
}
export function deleteTask(id: string): Promise<Result<'deleteTask'>> {
  return run(sources.deleteTask, [id]);
}
export function reorderTasks(listId: string, dragged: string, before: string): Promise<Result<'reorderTasks'>> {
  return run(sources.reorderTasks, [listId, dragged, before]);
}
export function loadSubtasks(parentId: string): Promise<Result<'loadSubtasks'>> {
  return run(sources.loadSubtasks, [parentId]);
}
export function loadMembers(listId: string): Promise<Result<'loadMembers'>> {
  return run(sources.loadMembers, [listId]);
}
export function assignTask(id: string, assigneeId: string): Promise<Result<'assignTask'>> {
  return run(sources.assignTask, [id, assigneeId]);
}
export function loadNotifications(): Promise<Result<'loadNotifications'>> {
  return run(sources.loadNotifications, []);
}
export function markNotificationsRead(): Promise<Result<'markNotificationsRead'>> {
  return run(sources.markNotificationsRead, []);
}
export function loadBoardSubtasks(listId: string): Promise<Result<'loadBoardSubtasks'>> {
  return run(sources.loadBoardSubtasks, [listId]);
}
export function createSubtask(listId: string, parentId: string, title: string): Promise<Result<'createSubtask'>> {
  return run(sources.createSubtask, [listId, parentId, title]);
}
export function loadSections(listId: string): Promise<Result<'loadSections'>> {
  return run(sources.loadSections, [listId]);
}
export function createSection(listId: string, name: string, icon: string, color: string): Promise<Result<'createSection'>> {
  return run(sources.createSection, [listId, name, icon, color]);
}
export function renameSection(a0: string, sectionId: string, name: string): Promise<Result<'renameSection'>> {
  return run(sources.renameSection, [a0, sectionId, name]);
}
export function updateSection(a0: string, sectionId: string, icon: string, color: string): Promise<Result<'updateSection'>> {
  return run(sources.updateSection, [a0, sectionId, icon, color]);
}
export function lucideIcon(name: string): Promise<Result<'lucideIcon'>> {
  return run(sources.lucideIcon, [name]);
}
export function lucideSearch(q: string): Promise<Result<'lucideSearch'>> {
  return run(sources.lucideSearch, [q]);
}
export function loadTaskFolders(): Promise<Result<'loadTaskFolders'>> {
  return run(sources.loadTaskFolders, []);
}
export function createFolder(name: string): Promise<Result<'createFolder'>> {
  return run(sources.createFolder, [name]);
}
export function updateList(id: string, name: string, folderId: string, icon: string, color: string, grocery: boolean): Promise<Result<'updateList'>> {
  return run(sources.updateList, [id, name, folderId, icon, color, grocery]);
}
export function deleteList(id: string): Promise<Result<'deleteList'>> {
  return run(sources.deleteList, [id]);
}
export function loadListShares(listId: string): Promise<Result<'loadListShares'>> {
  return run(sources.loadListShares, [listId]);
}
export function shareListWith(listId: string, email: string, permission: string): Promise<Result<'shareListWith'>> {
  return run(sources.shareListWith, [listId, email, permission]);
}
export function unshareList(shareId: string): Promise<Result<'unshareList'>> {
  return run(sources.unshareList, [shareId]);
}
export function loadSharedLists(): Promise<Result<'loadSharedLists'>> {
  return run(sources.loadSharedLists, []);
}
export function loadTaskNotes(taskId: string): Promise<Result<'loadTaskNotes'>> {
  return run(sources.loadTaskNotes, [taskId]);
}
export function addTaskNote(taskId: string, body: string): Promise<Result<'addTaskNote'>> {
  return run(sources.addTaskNote, [taskId, body]);
}
export function removeTaskNote(taskId: string, noteId: string): Promise<Result<'removeTaskNote'>> {
  return run(sources.removeTaskNote, [taskId, noteId]);
}
export function loadAttachments(taskId: string): Promise<Result<'loadAttachments'>> {
  return run(sources.loadAttachments, [taskId]);
}
export function uploadTaskImages(taskId: string, files: string): Promise<Result<'uploadTaskImages'>> {
  return run(sources.uploadTaskImages, [taskId, files]);
}
export function loadProfile(): Promise<Result<'loadProfile'>> {
  return run(sources.loadProfile, []);
}
export function updateName(name: string): Promise<Result<'updateName'>> {
  return run(sources.updateName, [name]);
}
export function updateStyle(icon: string, color: string): Promise<Result<'updateStyle'>> {
  return run(sources.updateStyle, [icon, color]);
}
export function uploadAvatar(): Promise<Result<'uploadAvatar'>> {
  return run(sources.uploadAvatar, []);
}
export function removeAvatar(): Promise<Result<'removeAvatar'>> {
  return run(sources.removeAvatar, []);
}
export function changePassword(current: string, next: string): Promise<Result<'changePassword'>> {
  return run(sources.changePassword, [current, next]);
}
export function loadPrefs(): Promise<Result<'loadPrefs'>> {
  return run(sources.loadPrefs, []);
}
export function saveBackground(scheme: string, value: string): Promise<Result<'saveBackground'>> {
  return run(sources.saveBackground, [scheme, value]);
}
export function saveAppearance(value: string): Promise<Result<'saveAppearance'>> {
  return run(sources.saveAppearance, [value]);
}
export function setListView(id: string, mode: string): Promise<Result<'setListView'>> {
  return run(sources.setListView, [id, mode]);
}
export function loadCalendarView(today: string, anchor: string, mode: string, offset: number): Promise<Result<'loadCalendarView'>> {
  return run(sources.loadCalendarView, [today, anchor, mode, offset]);
}
export function liveTicket(attempt: number): Promise<Result<'liveTicket'>> {
  return run(sources.liveTicket, [attempt]);
}
export function loadRecentTasks(): Promise<Result<'loadRecentTasks'>> {
  return run(sources.loadRecentTasks, []);
}
export function loadRecentEvents(today: string, hidden: string[]): Promise<Result<'loadRecentEvents'>> {
  return run(sources.loadRecentEvents, [today, hidden]);
}
export function loadCalendars(): Promise<Result<'loadCalendars'>> {
  return run(sources.loadCalendars, []);
}
export function subscribeCalendar(url: string, name: string, username: string, password: string): Promise<Result<'subscribeCalendar'>> {
  return run(sources.subscribeCalendar, [url, name, username, password]);
}
export function discoverCaldav(url: string, username: string, password: string): Promise<Result<'discoverCaldav'>> {
  return run(sources.discoverCaldav, [url, username, password]);
}
export function connectCaldav(url: string, username: string, password: string, picked: string): Promise<Result<'connectCaldav'>> {
  return run(sources.connectCaldav, [url, username, password, picked]);
}
export function syncCalendar(id: string): Promise<Result<'syncCalendar'>> {
  return run(sources.syncCalendar, [id]);
}
export function createCalendar(name: string): Promise<Result<'createCalendar'>> {
  return run(sources.createCalendar, [name]);
}
export function updateCalendar(id: string, name: string, color: string, isActive: boolean): Promise<Result<'updateCalendar'>> {
  return run(sources.updateCalendar, [id, name, color, isActive]);
}
export function deleteCalendar(id: string): Promise<Result<'deleteCalendar'>> {
  return run(sources.deleteCalendar, [id]);
}
export function createEvent(calendarId: string, title: string, notes: string, url: string, location: string, allDay: boolean, startDay: string, startTime: string, endDay: string, endTime: string, repeat: string, alert: string, attendees: string[]): Promise<Result<'createEvent'>> {
  return run(sources.createEvent, [calendarId, title, notes, url, location, allDay, startDay, startTime, endDay, endTime, repeat, alert, attendees]);
}
export function updateEvent(eventId: string, title: string, notes: string, url: string, location: string, allDay: boolean, startDay: string, startTime: string, endDay: string, endTime: string, repeat: string, alert: string, attendees: string[]): Promise<Result<'updateEvent'>> {
  return run(sources.updateEvent, [eventId, title, notes, url, location, allDay, startDay, startTime, endDay, endTime, repeat, alert, attendees]);
}
export function deleteEvent(eventId: string): Promise<Result<'deleteEvent'>> {
  return run(sources.deleteEvent, [eventId]);
}
export function placeTask(listId: string, taskId: string, sectionId: string, before: string, doneFlag: string): Promise<Result<'placeTask'>> {
  return run(sources.placeTask, [listId, taskId, sectionId, before, doneFlag]);
}
export function sortTasks(listId: string, spec: string): Promise<Result<'sortTasks'>> {
  return run(sources.sortTasks, [listId, spec]);
}
export function placeSection(listId: string, id: string, before: string): Promise<Result<'placeSection'>> {
  return run(sources.placeSection, [listId, id, before]);
}
// Boards linked to a Forgejo repo (documentation/backend/services/forgejo.md).
export function loadForgejo(): Promise<Result<'loadForgejo'>> {
  return run(sources.loadForgejo, []);
}
export function loadForgejoLink(listId: string): Promise<Result<'loadForgejoLink'>> {
  return run(sources.loadForgejoLink, [listId]);
}
export function loadForgejoRepos(accountId: string): Promise<Result<'loadForgejoRepos'>> {
  return run(sources.loadForgejoRepos, [accountId]);
}
export function loadForgejoRepo(accountId: string, name: string): Promise<Result<'loadForgejoRepo'>> {
  return run(sources.loadForgejoRepo, [accountId, name]);
}
export function loadForgejoPeople(listId: string): Promise<Result<'loadForgejoPeople'>> {
  return run(sources.loadForgejoPeople, [listId]);
}
export function connectForgejo(address: string, token: string): Promise<Result<'connectForgejo'>> {
  return run(sources.connectForgejo, [address, token]);
}
export function disconnectForgejo(accountId: string): Promise<Result<'disconnectForgejo'>> {
  return run(sources.disconnectForgejo, [accountId]);
}
export function linkForgejo(listId: string, accountId: string, name: string, labelIds: string[], people: string[], bots: string[]): Promise<Result<'linkForgejo'>> {
  return run(sources.linkForgejo, [listId, accountId, name, labelIds, people, bots]);
}
export function saveForgejoPeople(listId: string, people: string[], bots: string[]): Promise<Result<'saveForgejoPeople'>> {
  return run(sources.saveForgejoPeople, [listId, people, bots]);
}
export function syncForgejo(listId: string): Promise<Result<'syncForgejo'>> {
  return run(sources.syncForgejo, [listId]);
}
export function unlinkForgejo(listId: string): Promise<Result<'unlinkForgejo'>> {
  return run(sources.unlinkForgejo, [listId]);
}
