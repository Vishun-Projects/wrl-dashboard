'use client';

import React, { useState, useEffect, useRef, useMemo, useCallback } from 'react';
import NextImage from 'next/image';
import axios from 'axios';
import { resolveAvatarDisplayUrl } from '@/lib/auth/avatar-url';
import { 
  Users, 
  UserPlus, 
  Building2, 
  Shield, 
  Trash2, 
  Pencil, 
  Check, 
  X,
  Search,
  Key,
  Mail
} from 'lucide-react';
import { useRouter } from 'next/navigation';
import { feedback } from '@/lib/ui/feedback';
import { useUser } from '@/components/layout/DashboardLayout';
import { seesAllOfficesForUser, canAssignMisEmail } from '@/lib/auth/rbac-catalog';
import { PageShell } from '@/components/layout/PageShell';
import { TableSkeleton } from '@/components/ui/DataTableLoading';
import BranchTree from '@/components/shared/BranchTree';
import {
  collectDescendantIds,
  idsForSelectAllMatching,
} from '@/components/shared/branch-tree-helpers';
import {
  AdminToolbar,
  AdminStatPill,
  AdminTableCard,
  AdminTable,
  AdminThead,
  AdminTh,
  AdminTr,
  AdminTd,
  RoleBadge,
  ChipList,
  AdminIconButton,
} from '@/components/admin/AdminUi';
import { ConfirmDialog } from '@/components/ui/ConfirmDialog';
import { sortRows, toggleSort, type TableSortState } from '@/lib/ui/table-sort';
import { ModalBackdrop } from '@/components/ui/ModalBackdrop';
import { ModalPortal } from '@/components/ui/ModalPortal';
import type { AdminOffice, AdminRole, AdminUser, FormData, UserSortKey } from './users-page.types';

export default function AdminUsersPage() {
  const { userProfile } = useUser();
  const apiOpts = useMemo(() => ({ withCredentials: true as const }), []);
  const [users, setUsers] = useState<AdminUser[]>([]);
  const [roles, setRoles] = useState<AdminRole[]>([]);
  const [offices, setOffices] = useState<AdminOffice[]>([]);
  const [loading, setLoading] = useState(true);
  const [showAddModal, setShowAddModal] = useState(false);
  const [editingUser, setEditingUser] = useState<AdminUser | null>(null);
  const [search, setSearch] = useState('');
  const [sort, setSort] = useState<TableSortState<UserSortKey> | null>(null);
  const [branchSearch, setBranchSearch] = useState('');
  const [activeTab, setActiveTab] = useState<'profile' | 'access'>('profile');
  const [showOnlySelectedBranches, setShowOnlySelectedBranches] = useState(false);
  const [showPasswordModal, setShowPasswordModal] = useState(false);
  const [selectedUserForPassword, setSelectedUserForPassword] = useState<AdminUser | null>(null);
  const [newPassword, setNewPassword] = useState('');
  const [updatingPassword, setUpdatingPassword] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<{ id: string; name: string } | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [officesLoading, setOfficesLoading] = useState(false);
  const bootstrapInflightRef = useRef<Promise<void> | null>(null);

  type UserFormErrors = {
    name?: string;
    email?: string;
    password?: string;
    role_ids?: string;
  };

  function validateUserForm(
    data: FormData,
    isEdit: boolean
  ): UserFormErrors {
    const errors: UserFormErrors = {};
    if (!data.name.trim()) {
      errors.name = 'Full name is required';
    }
    if (!isEdit) {
      const email = data.email.trim();
      if (!email) {
        errors.email = 'Email is required';
      } else if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
        errors.email = 'Enter a valid email address';
      }
      if (!data.password) {
        errors.password = 'Password is required';
      } else if (data.password.length < 6) {
        errors.password = 'Password must be at least 6 characters';
      }
    }
    if (!data.role_ids?.length) {
      errors.role_ids = 'Select at least one system role';
    }
    return errors;
  }

  const emptyFormData = (rolesList: AdminRole[] = roles): FormData => {
    const first = rolesList[0];
    const roleSlug = first?.name
      ? String(first.name).toLowerCase().replace(/\s+/g, '_')
      : 'branch_manager';
    return {
      name: '',
      email: '',
      password: '',
      role: roleSlug,
      role_id: first?.id ?? '',
      role_ids: first?.id ? [String(first.id)] : ([] as string[]),
      office_ids: [] as string[],
      visible_statuses: [] as string[],
      mis_email_enabled: false,
    };
  };

  const [formData, setFormData] = useState(emptyFormData([]));
  const [showValidation, setShowValidation] = useState(false);

  const formErrors = validateUserForm(formData, !!editingUser);
  const isFormValid = Object.keys(formErrors).length === 0;

  const router = useRouter();

  const inputClass = (hasError: boolean) =>
    `w-full h-9 bg-bg-canvas border rounded-md px-3 text-[13px] transition-all focus:outline-none focus:ring-2 ${
      hasError
        ? 'border-rose-300 focus:border-rose-500 focus:ring-rose-500/20'
        : 'border-slate-200 focus:ring-indigo-500/20 focus:border-indigo-500'
    }`;

  const ensureOfficesLoaded = useCallback(async () => {
    if (offices.length > 0 || officesLoading) return;
    setOfficesLoading(true);
    try {
      const res = await axios.get('/api/offices', apiOpts);
      setOffices(res.data);
    } catch {
      feedback.actionFailed('Failed to load branch list');
    } finally {
      setOfficesLoading(false);
    }
  }, [apiOpts, offices.length, officesLoading]);

  const fetchInitialData = useCallback(async () => {
    if (bootstrapInflightRef.current) {
      await bootstrapInflightRef.current;
      return;
    }
    const run = (async () => {
    setLoading(true);
    try {
      const res = await axios.get('/api/admin/bootstrap?fresh=1', apiOpts);
      setUsers(res.data.users);
      setRoles(res.data.roles);
    } catch (err) {
      const status = (err as { response?: { status?: number; data?: unknown } }).response?.status;
      const data = (err as { response?: { data?: unknown } }).response?.data;
      if (status === 401) {
        const { isSessionExpiredResponse, showSessionExpired } = await import(
          '@/lib/auth/session-expired-client'
        );
        if (isSessionExpiredResponse(status, data)) {
          showSessionExpired();
        } else {
          router.push('/login');
        }
        return;
      }
      if (status === 403) {
        router.push('/dashboard');
      }
    } finally {
      setLoading(false);
    }
    })();
    bootstrapInflightRef.current = run;
    try {
      await run;
    } finally {
      bootstrapInflightRef.current = null;
    }
  }, [apiOpts, router]);

  useEffect(() => {
    if (!userProfile?.id) return;
    void fetchInitialData();
  }, [userProfile?.id, fetchInitialData]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setShowValidation(true);
    const errors = validateUserForm(formData, !!editingUser);
    if (Object.keys(errors).length > 0) {
      const needsProfile =
        errors.name || errors.email || errors.password || errors.role_ids;
      if (needsProfile) setActiveTab('profile');
      return;
    }
    try {
      const role_ids = [...new Set((formData.role_ids ?? []).map((id) => String(id)))];
      const payload = {
        name: formData.name,
        email: formData.email,
        password: formData.password,
        role: formData.role,
        role_id: role_ids[0] ?? formData.role_id,
        role_ids,
        office_ids: formData.office_ids,
        visible_statuses: formData.visible_statuses,
        mis_email_enabled: formData.mis_email_enabled,
      };
      if (editingUser) {
        const res = await axios.put(
          '/api/admin/users',
          { ...payload, id: editingUser.id },
          apiOpts
        );
        if (Array.isArray(res.data?.role_ids) && res.data.role_ids.length < 1) {
          feedback.actionFailed('Roles did not save — try again');
          return;
        }
      } else {
        const res = await axios.post('/api/admin/users', payload, apiOpts);
        if (res.data?.recovered) {
          feedback.actionSuccess('User profile completed (login already existed)');
        } else {
          feedback.actionSuccess('User created successfully');
        }
        setShowAddModal(false);
        setEditingUser(null);
        setFormData(emptyFormData());
        setShowValidation(false);
        setBranchSearch('');
        fetchInitialData();
        return;
      }
      setShowAddModal(false);
      setEditingUser(null);
      setFormData(emptyFormData());
      setShowValidation(false);
      setBranchSearch('');
      fetchInitialData();
      feedback.actionSuccess('User updated successfully');
    } catch (err: unknown) {
      feedback.actionFailed(
        axios.isAxiosError(err) ? String(err.response?.data?.error || 'Operation failed') : 'Operation failed'
      );
    }
  };

  const handleDelete = async () => {
    if (!deleteTarget) return;
    setDeleting(true);
    try {
      await axios.delete(`/api/admin/users?id=${deleteTarget.id}`, apiOpts);
      feedback.actionSuccess('User deleted successfully');
      setDeleteTarget(null);
      fetchInitialData();
    } catch (err: unknown) {
      feedback.actionFailed(
        axios.isAxiosError(err) ? String(err.response?.data?.error || 'Delete failed') : 'Delete failed'
      );
    } finally {
      setDeleting(false);
    }
  };

  const handleUpdatePassword = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedUserForPassword || !newPassword.trim()) return;
    
    setUpdatingPassword(true);
    try {
      await axios.post(
        '/api/admin/users/password',
        { userId: selectedUserForPassword.id, newPassword },
        apiOpts
      );
      feedback.actionSuccess('Password updated successfully');
      setShowPasswordModal(false);
      setNewPassword('');
      setSelectedUserForPassword(null);
    } catch (err: unknown) {
      feedback.actionFailed(
        axios.isAxiosError(err)
          ? String(err.response?.data?.error || 'Password update failed')
          : 'Password update failed'
      );
    } finally {
      setUpdatingPassword(false);
    }
  };

  

  const filteredUsers = users.filter(u => 
    u.name?.toLowerCase().includes(search.toLowerCase()) || 
    u.email?.toLowerCase().includes(search.toLowerCase())
  );

  const userRoleIds = (u: { role_ids?: unknown; role_id?: unknown }): string[] => {
    if (Array.isArray(u.role_ids) && u.role_ids.length > 0) {
      return [...new Set(u.role_ids.map((id) => String(id)))];
    }
    if (u.role_id) return [String(u.role_id)];
    return [];
  };

  const unionRolePermissions = useCallback((roleIds: string[]): string[] => {
    const set = new Set<string>();
    for (const id of roleIds.map(String)) {
      const roleObj = roles.find((r) => String(r.id) === id);
      const raw = roleObj?.permissions;
      const perms = Array.isArray(raw)
        ? raw
        : typeof raw === 'string'
          ? (() => {
              try {
                const parsed = JSON.parse(raw);
                return Array.isArray(parsed) ? parsed : [];
              } catch {
                return [];
              }
            })()
          : [];
      for (const p of perms) set.add(String(p));
    }
    return [...set];
  }, [roles]);

  const getRoleInfo = useCallback((u: AdminUser) => {
    const roleIds = userRoleIds(u);
    const rolePerms = unionRolePermissions(roleIds);
    const isNational = seesAllOfficesForUser(rolePerms, u.role ?? '', u.office_ids ?? []);
    const roleNames = roleIds
      .map((id) => roles.find((r) => String(r.id) === String(id))?.name)
      .filter(Boolean) as string[];
    const roleName =
      roleNames.length > 0
        ? roleNames.join(', ')
        : u.role === 'hod'
          ? 'HOD'
          : 'Branch Manager';
    const canMisEmail = canAssignMisEmail(rolePerms);
    return { isHod: isNational, roleName, roleNames, canMisEmail };
  }, [roles, unionRolePermissions]);

  const formRolePerms = unionRolePermissions(formData.role_ids);
  const formRoleCanMisEmail = canAssignMisEmail(formRolePerms);

  const toggleFormRole = (role: AdminRole) => {
    const roleId = String(role.id);
    setFormData((prev) => {
      const selected = new Set((prev.role_ids ?? []).map(String));
      if (selected.has(roleId)) {
        if (selected.size <= 1) return prev;
        selected.delete(roleId);
      } else {
        selected.add(roleId);
      }
      const role_ids = [...selected];
      const primary = roles.find((r) => String(r.id) === role_ids[0]);
      const perms = unionRolePermissions(role_ids);
      const canEmail = canAssignMisEmail(perms);
      return {
        ...prev,
        role_ids,
        role_id: role_ids[0] ?? '',
        role: primary?.name
          ? String(primary.name).toLowerCase().replace(/\s+/g, '_')
          : prev.role,
        mis_email_enabled: canEmail ? prev.mis_email_enabled : false,
      };
    });
  };

  const branchLabelsForUser = useCallback((u: AdminUser) => {
    const ids = u.office_ids ?? [];
    if (seesAllOfficesForUser([], u.role ?? '', ids)) {
      return ['All branches'];
    }
    if (offices.length === 0) {
      return ids.length > 0 ? [`${ids.length} branch${ids.length === 1 ? '' : 'es'}`] : ['All branches'];
    }
    return ids.map((id: string) => {
      const office = offices.find((o) => String(o.ncode) === id);
      return office?.vcompanyname || id;
    });
  }, [offices]);

  const sortedUsers = useMemo(() => {
    if (!sort) return filteredUsers;
    return sortRows(filteredUsers, (u) => {
      const { roleName, isHod } = getRoleInfo(u);
      const branchLabels = branchLabelsForUser(u);
      switch (sort.key) {
        case 'user':
          return u.name ?? u.email ?? '';
        case 'role':
          return roleName;
        case 'statuses':
          return isHod ? 'All statuses' : (u.visible_statuses ?? []).join(', ');
        case 'branches':
          return branchLabels.join(', ');
        case 'misEmail':
          return Boolean(u.mis_email_enabled);
        default:
          return '';
      }
    }, sort.dir);
  }, [filteredUsers, sort, getRoleInfo, branchLabelsForUser]);

  const handleSort = (key: UserSortKey) => {
    setSort((p) => toggleSort(p, key, key === 'user' || key === 'role' ? 'asc' : 'desc'));
  };

  const selectedBranchChips = useMemo(() => {
    if (formData.office_ids.length === 0 || offices.length === 0) return [];
    const byId = new Map(offices.map((o) => [String(o.ncode), o.vcompanyname]));
    return formData.office_ids
      .map((id) => ({ id: String(id), label: byId.get(String(id)) || String(id) }))
      .sort((a, b) => a.label.localeCompare(b.label));
  }, [formData.office_ids, offices]);

  const setOfficeIds = (ids: string[]) => {
    setFormData((prev) => ({ ...prev, office_ids: ids.map(String) }));
  };

  const removeBranchSelection = (id: string) => {
    const toRemove = new Set(collectDescendantIds(offices, id));
    setOfficeIds(formData.office_ids.filter((i) => !toRemove.has(String(i))));
  };

  const selectMatchingBranches = () => {
    const matching = idsForSelectAllMatching(offices, branchSearch);
    setOfficeIds(Array.from(new Set([...formData.office_ids.map(String), ...matching])));
  };

  const openUserModal = (user?: AdminUser) => {
    void ensureOfficesLoaded();
    setBranchSearch('');
    setShowOnlySelectedBranches(false);
    setShowValidation(false);
    if (user) {
      setEditingUser(user);
      setFormData({
        name: user.name ?? '',
        email: user.email ?? '',
        password: '',
        role: user.role ?? '',
        role_id: user.role_id ?? '',
        role_ids: userRoleIds(user),
        office_ids: user.office_ids || [],
        visible_statuses: user.visible_statuses || [],
        mis_email_enabled: Boolean(user.mis_email_enabled),
      });
      setActiveTab('profile');
    } else {
      setEditingUser(null);
      setFormData(emptyFormData());
      setActiveTab('profile');
    }
    setShowAddModal(true);
  };

  return (
    <PageShell
      title="User Management"
      subtitle="Manage portal accounts, roles, and branch access"
      icon={<Users size={16} />}
      bodyClassName="flex min-h-0 flex-1 flex-col overflow-hidden bg-bg-soft"
      toolbar={
        <AdminToolbar
          search={search}
          onSearchChange={setSearch}
          searchPlaceholder="Search by name or email..."
        >
          <AdminStatPill label="Total" value={loading ? '…' : users.length} />
          <AdminStatPill label="Showing" value={loading ? '…' : filteredUsers.length} />
        </AdminToolbar>
      }
      actions={
        <button
          onClick={() => openUserModal()}
          className="flex h-9 items-center gap-2 rounded-md bg-slate-900 px-4 text-xs font-medium text-white transition-colors hover:bg-slate-800 ui-label"
        >
          <UserPlus size={14} />
          Add User
        </button>
      }
    >
      <div className="flex min-h-0 flex-1 flex-col p-4">
        <AdminTableCard isEmpty={!loading && filteredUsers.length === 0}>
          {loading ? (
            <TableSkeleton columns={6} rows={8} />
          ) : (
          <AdminTable>
            <AdminThead>
              <tr>
                <AdminTh
                  className="w-[28%]"
                  sortable
                  sortKey="user"
                  sort={sort}
                  onSort={(k) => handleSort(k as UserSortKey)}
                >
                  User
                </AdminTh>
                <AdminTh
                  className="w-[14%]"
                  sortable
                  sortKey="role"
                  sort={sort}
                  onSort={(k) => handleSort(k as UserSortKey)}
                >
                  Role
                </AdminTh>
                <AdminTh
                  className="w-[22%]"
                  sortable
                  sortKey="statuses"
                  sort={sort}
                  onSort={(k) => handleSort(k as UserSortKey)}
                >
                  Visible statuses
                </AdminTh>
                <AdminTh
                  className="w-[22%]"
                  sortable
                  sortKey="branches"
                  sort={sort}
                  onSort={(k) => handleSort(k as UserSortKey)}
                >
                  Branches
                </AdminTh>
                <AdminTh
                  className="w-[10%]"
                  sortable
                  sortKey="misEmail"
                  sort={sort}
                  onSort={(k) => handleSort(k as UserSortKey)}
                >
                  MIS email
                </AdminTh>
                <AdminTh align="right" className="w-[14%]">Actions</AdminTh>
              </tr>
            </AdminThead>
            <tbody>
              {sortedUsers.map((u) => {
                const { isHod, roleName, roleNames, canMisEmail } = getRoleInfo(u);
                const branchLabels = branchLabelsForUser(u);
                const displayRoles = roleNames.length > 0 ? roleNames : [roleName];

                return (
                  <AdminTr key={u.id}>
                    <AdminTd>
                      <div className="flex items-center gap-3">
                        <div className="relative flex h-9 w-9 flex-shrink-0 items-center justify-center overflow-hidden rounded-lg border border-slate-200 bg-slate-100 text-[11px] font-semibold text-slate-500">
                          {u.avatar_url ? (
                            <NextImage
                              src={resolveAvatarDisplayUrl(u.avatar_url) ?? ''}
                              alt=""
                              fill
                              unoptimized
                              className="h-full w-full object-cover"
                            />
                          ) : (
                            u.name?.charAt(0)?.toUpperCase()
                          )}
                        </div>
                        <div className="min-w-0">
                          <p className="truncate text-[13px] font-medium text-slate-800">{u.name}</p>
                          <p className="truncate text-[11px] text-slate-400">{u.email}</p>
                        </div>
                      </div>
                    </AdminTd>
                    <AdminTd>
                      <div className="flex flex-wrap gap-1">
                        {displayRoles.map((name) => (
                          <RoleBadge key={name} name={name} isHod={isHod} />
                        ))}
                      </div>
                    </AdminTd>
                    <AdminTd>
                      {isHod ? (
                        <span className="text-[11px] font-medium text-emerald-600">All statuses</span>
                      ) : (
                        <ChipList
                          items={u.visible_statuses ?? []}
                          maxVisible={2}
                          emptyLabel="Not configured"
                          variant="indigo"
                        />
                      )}
                    </AdminTd>
                    <AdminTd>
                      {isHod ? (
                        <span className="inline-flex items-center gap-1 text-[11px] font-medium text-emerald-600">
                          <Check size={12} /> Full access
                        </span>
                      ) : (
                        <ChipList
                          items={branchLabels}
                          maxVisible={1}
                          emptyLabel="No branches"
                        />
                      )}
                    </AdminTd>
                    <AdminTd>
                      {u.mis_email_enabled ? (
                        <span className="inline-flex items-center gap-1 rounded-md bg-emerald-50 px-2 py-0.5 text-[10px] font-medium text-emerald-700">
                          <Mail size={11} /> On
                        </span>
                      ) : canMisEmail ? (
                        <span className="text-[11px] text-slate-400">Off</span>
                      ) : (
                        <span className="text-[11px] text-slate-300" title="Assign MIS report permissions first">
                          —
                        </span>
                      )}
                    </AdminTd>
                    <AdminTd align="right">
                      <div className="flex items-center justify-end gap-1.5">
                        <AdminIconButton
                          variant="amber"
                          title="Reset password"
                          onClick={() => {
                            setSelectedUserForPassword(u);
                            setNewPassword('');
                            setShowPasswordModal(true);
                          }}
                        >
                          <Key size={13} />
                        </AdminIconButton>
                        <AdminIconButton
                          title="Edit user"
                          onClick={() => openUserModal(u)}
                        >
                          <Pencil size={13} />
                        </AdminIconButton>
                        {userProfile?.id !== u.id && (
                          <AdminIconButton
                            variant="danger"
                            title="Delete user"
                            onClick={() => setDeleteTarget({ id: u.id, name: u.name || u.email || '' })}
                          >
                            <Trash2 size={13} />
                          </AdminIconButton>
                        )}
                      </div>
                    </AdminTd>
                  </AdminTr>
                );
              })}
            </tbody>
          </AdminTable>
          )}
        </AdminTableCard>
      </div>

      {/* Modal - Simplified Sidebar Layout (Shadcn Style) */}
      {showAddModal && (
        <ModalPortal open={showAddModal}>
        <div className="fixed inset-0 z-[200] flex items-center justify-center p-4">
          <ModalBackdrop onClick={() => setShowAddModal(false)} />
          <div className="relative z-[1] flex max-h-[min(580px,85vh)] w-full max-w-2xl overflow-hidden rounded-xl border border-slate-200 bg-bg-canvas shadow-xl animate-in zoom-in-95 duration-200">
            {/* Sidebar Navigation */}
            <div className="w-40 flex-shrink-0 bg-bg-soft border-r border-slate-200 flex flex-col">
              <div className="px-3 py-3 border-b border-slate-200">
                <h2 className="text-[13px] font-medium text-slate-900">
                  {editingUser ? 'Edit User' : 'New User'}
                </h2>
                <p className="text-[10px] text-slate-500 mt-0.5 truncate">
                  {editingUser?.email || 'Account & access'}
                </p>
              </div>

              <nav className="flex-1 p-2 space-y-0.5">
                {([
                  { id: 'profile', label: 'Profile', icon: Users },
                  { id: 'access', label: 'Access', icon: Shield },
                ] as const).map((tab) => (
                  <button
                    key={tab.id}
                    onClick={() => {
                      setActiveTab(tab.id);
                      if (tab.id === 'access') void ensureOfficesLoaded();
                    }}
                    className={`w-full flex items-center gap-2 px-2.5 py-1.5 rounded-md text-[12px] font-medium transition-colors ${
                      activeTab === tab.id
                        ? 'bg-bg-canvas text-indigo-600 shadow-sm border border-slate-200'
                        : 'text-slate-600 hover:bg-slate-100'
                    }`}
                  >
                    <tab.icon size={14} />
                    {tab.label}
                  </button>
                ))}
              </nav>

              <div className="px-3 py-2.5 border-t border-slate-200 bg-bg-canvas/50 space-y-2">
                {!editingUser && (
                  <div>
                    <div className="text-[9px] font-medium uppercase tracking-wide text-slate-400 mb-1">
                      Required
                    </div>
                    <ul className="space-y-1">
                      {[
                        { key: 'name', label: 'Name', ok: !formErrors.name },
                        { key: 'email', label: 'Email', ok: !formErrors.email },
                        { key: 'password', label: 'Password', ok: !formErrors.password },
                        { key: 'role', label: 'Roles', ok: !formErrors.role_ids },
                      ].map((item) => (
                        <li
                          key={item.key}
                          className={`flex items-center gap-1.5 text-[10px] ${
                            item.ok ? 'text-emerald-600' : 'text-slate-500'
                          }`}
                        >
                          {item.ok ? (
                            <Check size={10} className="flex-shrink-0" />
                          ) : (
                            <span className="w-2.5 h-2.5 rounded-full border border-slate-300 flex-shrink-0" />
                          )}
                          {item.label}
                        </li>
                      ))}
                    </ul>
                  </div>
                )}
                <div className="flex justify-between gap-2 text-[10px] text-slate-500">
                  <span>Branches</span>
                  <span className="font-medium text-slate-700 tabular-nums">
                    {formData.office_ids.length === 0 ? 'All' : formData.office_ids.length}
                  </span>
                </div>
              </div>
            </div>

            {/* Main Content Area */}
            <div className="flex min-w-0 flex-1 flex-col bg-bg-canvas">
              <div className="h-10 px-4 border-b border-slate-100 flex items-center justify-between">
                <span className="text-[12px] font-medium text-slate-700">
                  {activeTab === 'profile' ? 'Profile' : 'Access'}
                </span>
                <button
                  onClick={() => setShowAddModal(false)}
                  className="p-1.5 hover:bg-slate-100 rounded-md text-slate-400 transition-colors"
                >
                  <X size={16} />
                </button>
              </div>

              <form
                id="admin-user-form"
                onSubmit={handleSubmit}
                noValidate
                className="flex-1 overflow-y-auto p-4 custom-scrollbar"
              >
                {activeTab === 'profile' ? (
                  <div className="space-y-3 animate-in fade-in duration-200">
                    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                      <div className="space-y-1 sm:col-span-2">
                        <label className="text-[11px] font-medium text-slate-700">
                          Full Name <span className="text-rose-500">*</span>
                        </label>
                        <input
                          required
                          aria-invalid={showValidation && !!formErrors.name}
                          className={inputClass(showValidation && !!formErrors.name)}
                          value={formData.name}
                          onChange={(e) => setFormData({ ...formData, name: e.target.value })}
                        />
                        {showValidation && formErrors.name && (
                          <p className="text-[11px] text-rose-600">{formErrors.name}</p>
                        )}
                      </div>

                      <div className={`space-y-1 ${editingUser ? 'sm:col-span-2' : ''}`}>
                        <label className="text-[11px] font-medium text-slate-700">
                          Email {!editingUser && <span className="text-rose-500">*</span>}
                        </label>
                        <input
                          required
                          type="email"
                          disabled={!!editingUser}
                          aria-invalid={showValidation && !!formErrors.email}
                          className={`${inputClass(showValidation && !!formErrors.email)} disabled:bg-bg-soft disabled:text-slate-500`}
                          value={formData.email}
                          onChange={(e) => setFormData({ ...formData, email: e.target.value })}
                        />
                        {showValidation && formErrors.email && (
                          <p className="text-[11px] text-rose-600">{formErrors.email}</p>
                        )}
                      </div>

                      {!editingUser && (
                        <div className="space-y-1">
                          <label className="text-[11px] font-medium text-slate-700">
                            Password <span className="text-rose-500">*</span>
                          </label>
                          <input
                            required
                            type="password"
                            minLength={6}
                            aria-invalid={showValidation && !!formErrors.password}
                            className={inputClass(showValidation && !!formErrors.password)}
                            value={formData.password}
                            onChange={(e) => setFormData({ ...formData, password: e.target.value })}
                          />
                          {showValidation && formErrors.password ? (
                            <p className="text-[11px] text-rose-600">{formErrors.password}</p>
                          ) : (
                            <p className="text-[10px] text-slate-400">Min 6 characters</p>
                          )}
                        </div>
                      )}
                    </div>

                    <div className="space-y-1.5">
                      <label className="text-[11px] font-medium text-slate-700">
                        System roles <span className="text-rose-500">*</span>
                      </label>
                      <div
                        className={`flex flex-wrap gap-1.5 rounded-md ${
                          showValidation && formErrors.role_ids ? 'ring-1 ring-rose-300 p-1' : ''
                        }`}
                      >
                        {roles.map((role) => {
                          const selected = formData.role_ids.map(String).includes(String(role.id));
                          return (
                            <button
                              key={role.id}
                              type="button"
                              title={role.description || role.name}
                              onClick={() => toggleFormRole(role)}
                              className={`inline-flex items-center gap-1 rounded-md border px-2 py-1 text-[11px] font-medium transition-colors ${
                                selected
                                  ? 'border-indigo-500 bg-indigo-50 text-indigo-700'
                                  : 'border-slate-200 text-slate-600 hover:border-slate-300'
                              }`}
                            >
                              {selected ? <Check size={11} className="flex-shrink-0" /> : null}
                              {role.name}
                            </button>
                          );
                        })}
                      </div>
                      {showValidation && formErrors.role_ids && (
                        <p className="text-[11px] text-rose-600">{formErrors.role_ids}</p>
                      )}
                    </div>

                    {editingUser ? (
                      <div className="flex items-center justify-between gap-3 rounded-md border border-slate-200 bg-bg-soft/50 px-3 py-2">
                        <div className="min-w-0">
                          <p className="text-[11px] font-medium text-slate-800 flex items-center gap-1.5">
                            <Mail size={12} className="text-slate-400 flex-shrink-0" />
                            Scheduled MIS digest
                          </p>
                          <p className="mt-0.5 text-[10px] text-slate-500 truncate">
                            {formRoleCanMisEmail
                              ? 'Send time from profile; needs Mail access + MIS reports'
                              : 'Needs Mail access + MIS report role first'}
                          </p>
                        </div>
                        <button
                          type="button"
                          disabled={!formRoleCanMisEmail}
                          title={
                            formRoleCanMisEmail
                              ? undefined
                              : 'Assign a role with “MIS email reports” plus MIS report access first'
                          }
                          onClick={() => {
                            if (!formRoleCanMisEmail) return;
                            setFormData((prev) => ({
                              ...prev,
                              mis_email_enabled: !prev.mis_email_enabled,
                            }));
                          }}
                          className={`relative h-5 w-9 flex-shrink-0 rounded-full transition-colors ${
                            !formRoleCanMisEmail
                              ? 'cursor-not-allowed bg-slate-200'
                              : formData.mis_email_enabled
                                ? 'bg-emerald-500'
                                : 'bg-slate-300'
                          }`}
                        >
                          <span
                            className={`absolute top-0.5 left-0.5 h-4 w-4 rounded-full bg-white shadow transition-transform ${
                              formData.mis_email_enabled && formRoleCanMisEmail
                                ? 'translate-x-4'
                                : ''
                            }`}
                          />
                        </button>
                      </div>
                    ) : null}
                  </div>
                ) : (
                  <div className="space-y-2 animate-in fade-in duration-200">
                    <div className="flex items-center justify-between gap-2">
                      <h4 className="text-[11px] font-medium text-slate-900 flex items-center gap-1.5">
                        <Building2 size={12} className="text-slate-400" />
                        Branch access
                      </h4>
                      <span className="text-[10px] text-slate-400 tabular-nums">
                        {formData.office_ids.length === 0
                          ? 'All branches'
                          : `${formData.office_ids.length} selected`}
                      </span>
                    </div>

                    {formData.office_ids.length === 0 ? (
                      <p className="text-[10px] text-emerald-700">
                        Empty selection = all branches. Tick offices to restrict.
                      </p>
                    ) : (
                      <p className="text-[10px] text-slate-500">
                        Parent checks include children. Clear restores all-branch access.
                      </p>
                    )}

                    {selectedBranchChips.length > 0 && (
                      <div className="flex flex-wrap gap-1 max-h-16 overflow-y-auto custom-scrollbar">
                        {selectedBranchChips.slice(0, 16).map((chip) => (
                          <button
                            key={chip.id}
                            type="button"
                            title={`Remove ${chip.label}`}
                            onClick={() => removeBranchSelection(chip.id)}
                            className="inline-flex items-center gap-1 rounded border border-slate-200 bg-bg-canvas px-1.5 py-0.5 text-[10px] text-slate-700 hover:border-rose-200 hover:bg-rose-50 hover:text-rose-700 transition-colors"
                          >
                            <span className="max-w-[110px] truncate">{chip.label}</span>
                            <X size={10} className="flex-shrink-0 opacity-60" />
                          </button>
                        ))}
                        {selectedBranchChips.length > 16 && (
                          <span className="inline-flex items-center px-1.5 py-0.5 text-[10px] text-slate-400">
                            +{selectedBranchChips.length - 16} more
                          </span>
                        )}
                      </div>
                    )}

                    <div className="border border-slate-200 rounded-lg overflow-hidden">
                      <div className="p-1.5 bg-bg-soft border-b border-slate-200 space-y-1.5">
                        <div className="relative">
                          <Search
                            className="absolute left-2 top-1/2 -translate-y-1/2 text-slate-400"
                            size={13}
                          />
                          <input
                            placeholder="Search branches…"
                            className="w-full h-7 bg-bg-canvas border border-slate-200 rounded pl-7 pr-7 text-[11px] focus:outline-none focus:border-indigo-500"
                            value={branchSearch}
                            onChange={(e) => setBranchSearch(e.target.value)}
                          />
                          {branchSearch ? (
                            <button
                              type="button"
                              onClick={() => setBranchSearch('')}
                              className="absolute right-1.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600"
                              aria-label="Clear search"
                            >
                              <X size={12} />
                            </button>
                          ) : null}
                        </div>
                        <div className="flex flex-wrap items-center gap-1">
                          <button
                            type="button"
                            disabled={officesLoading || offices.length === 0}
                            onClick={selectMatchingBranches}
                            className="text-[10px] font-medium px-1.5 py-0.5 bg-bg-canvas border border-slate-200 text-slate-700 rounded hover:bg-slate-50 disabled:opacity-40 transition-colors"
                          >
                            {branchSearch.trim() ? 'Select matches' : 'Select all'}
                          </button>
                          <button
                            type="button"
                            disabled={formData.office_ids.length === 0}
                            onClick={() => setOfficeIds([])}
                            className="text-[10px] font-medium px-1.5 py-0.5 bg-bg-canvas border border-slate-200 text-slate-700 rounded hover:bg-slate-50 disabled:opacity-40 transition-colors"
                          >
                            Clear
                          </button>
                          <button
                            type="button"
                            disabled={formData.office_ids.length === 0}
                            onClick={() => setShowOnlySelectedBranches((v) => !v)}
                            className={`text-[10px] font-medium px-1.5 py-0.5 border rounded transition-colors disabled:opacity-40 ${
                              showOnlySelectedBranches
                                ? 'border-indigo-300 bg-indigo-50 text-indigo-700'
                                : 'border-slate-200 bg-bg-canvas text-slate-700 hover:bg-slate-50'
                            }`}
                          >
                            {showOnlySelectedBranches
                              ? 'Showing selected'
                              : `Selected (${formData.office_ids.length})`}
                          </button>
                        </div>
                      </div>
                      <div className="max-h-[320px] overflow-y-auto custom-scrollbar p-1.5">
                        {officesLoading && offices.length === 0 ? (
                          <p className="px-3 py-4 text-center text-[11px] text-slate-400">
                            Loading branches…
                          </p>
                        ) : (
                          <BranchTree
                            offices={offices}
                            selectedIds={formData.office_ids}
                            setSelectedIds={setOfficeIds}
                            single={false}
                            search={branchSearch}
                            onlySelected={showOnlySelectedBranches}
                          />
                        )}
                      </div>
                    </div>
                  </div>
                )}
              </form>

              <div className="px-4 py-2.5 border-t border-slate-100 flex items-center justify-end gap-2 bg-bg-soft/50">
                <button
                  type="button"
                  onClick={() => {
                    setShowAddModal(false);
                    setShowValidation(false);
                  }}
                  className="px-3 h-8 text-slate-600 rounded-md font-medium text-[12px] hover:bg-slate-100 transition-colors"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  form="admin-user-form"
                  disabled={!isFormValid}
                  title={
                    !isFormValid
                      ? 'Fill in all required fields (see checklist on the left)'
                      : undefined
                  }
                  className="px-4 h-8 bg-slate-950 text-white rounded-md font-medium text-[12px] hover:bg-slate-800 transition-colors disabled:cursor-not-allowed disabled:opacity-45"
                >
                  {editingUser ? 'Save' : 'Create'}
                </button>
              </div>
            </div>
          </div>
        </div>
        </ModalPortal>
      )}

      {/* Password Reset Modal */}
      {showPasswordModal && (
        <ModalPortal open={showPasswordModal}>
        <div className="fixed inset-0 z-[200] flex items-center justify-center p-4">
          <ModalBackdrop onClick={() => setShowPasswordModal(false)} />
          <div className="relative z-[1] w-full max-w-md rounded-xl border border-slate-200 bg-bg-canvas p-6 shadow-2xl animate-in zoom-in-95 duration-200">
            <div className="flex items-center justify-between mb-4">
              <div className="flex items-center gap-3">
                <div className="w-10 h-10 rounded-full bg-amber-50 flex items-center justify-center text-amber-600">
                  <Key size={20} />
                </div>
                <div>
                  <h3 className="text-[15px] font-medium text-slate-900">Reset Password</h3>
                  <p className="text-[11px] text-slate-500">Updating for {selectedUserForPassword?.name}</p>
                </div>
              </div>
              <button 
                onClick={() => setShowPasswordModal(false)}
                className="p-2 hover:bg-slate-100 rounded-lg text-slate-400 transition-colors"
              >
                <X size={18} />
              </button>
            </div>

            <form onSubmit={handleUpdatePassword} className="space-y-4">
              <div className="space-y-1.5">
                <label className="text-[12px] font-medium text-slate-700">New Password</label>
                <input 
                  required type="password"
                  autoFocus
                  placeholder="Enter new secure password"
                  className="w-full h-10 bg-bg-canvas border border-slate-200 rounded-lg px-3 text-[13px] focus:outline-none focus:ring-2 focus:ring-amber-500/20 focus:border-amber-500 transition-all"
                  value={newPassword}
                  onChange={(e) => setNewPassword(e.target.value)}
                />
              </div>

              <div className="flex items-center justify-end gap-3 pt-2">
                <button 
                  type="button" onClick={() => setShowPasswordModal(false)}
                  className="px-4 h-10 text-slate-600 rounded-lg font-medium text-[13px] hover:bg-slate-100 transition-all"
                >
                  Cancel
                </button>
                <button 
                  type="submit"
                  disabled={updatingPassword || !newPassword.trim()}
                  className="px-6 h-10 bg-slate-950 text-white rounded-xl font-medium text-[13px] hover:bg-slate-800 transition-colors disabled:opacity-50"
                >
                  {updatingPassword ? 'Updating...' : 'Update Password'}
                </button>
              </div>
            </form>
          </div>
        </div>
        </ModalPortal>
      )}

      <ConfirmDialog
        open={deleteTarget !== null}
        title="Delete user?"
        description={
          deleteTarget ? (
            <>
              Are you sure you want to delete <span className="font-medium">{deleteTarget.name}</span>?
              This cannot be undone.
            </>
          ) : null
        }
        confirmLabel="Delete user"
        cancelLabel="Cancel"
        variant="danger"
        loading={deleting}
        onConfirm={() => void handleDelete()}
        onCancel={() => {
          if (!deleting) setDeleteTarget(null);
        }}
      />
    </PageShell>
  );
}
