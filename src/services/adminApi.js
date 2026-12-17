// Admin API client (admins only; the server rejects everyone else).

import { call, post } from './tradeApi.js'

export const fetchAdmin = () => call('/api/admin-users')

// action: 'disable' | 'enable' | 'delete' | 'reset-password'
export const userAction = (action, id, extra = {}) => post('/api/admin-users', { action, id, ...extra })

// action: 'add' | 'remove'
export const allowListAction = (action, email) => post('/api/admin-allowed', { action, email })
