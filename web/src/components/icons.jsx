// Professional, consistent stroke icons (Lucide, MIT). One component, one
// name → icon map, so pages never import the library directly.
//
//   <Icon name="camera" />            18 px, inherits the text colour
//   <Icon name="download" size={14} /> inline next to a label
import {
  LayoutDashboard, ListFilter, Users, UserRound, Library, FileText, Eye, ClipboardCheck, UserCheck, BarChart3, Building2, Building,
  Settings, LogOut, Sun, Moon, Menu, IdCard, Activity, TriangleAlert, Inbox, CircleHelp, Bell, Pencil, Copy, Folder,
  FolderOpen, ClipboardList, Mic, Trash2, LayoutGrid, Mail, Paperclip, Lock, Shield, ShieldAlert, Target, GraduationCap,
  List, ListChecks, Brain, Download, Upload, Check, CircleCheck, SquareCheck, CircleX, CircleAlert, X, Camera, CameraOff,
  Monitor, Sparkles, Sparkle, KeyRound, Timer, Clock, Hourglass, Lightbulb, Ban, Calculator, Flag, Keyboard, Printer,
  Star, TrendingDown, Trophy, Pause, Play, NotebookPen, Phone, LifeBuoy, Hand, ExternalLink, RotateCcw, Undo2, Send,
  Briefcase, MapPin, Calendar, Plus, GripVertical, Globe, Search,
  ArrowLeft, ArrowRight, ArrowUp, ArrowDown, ChevronDown, MessageSquare, FileSpreadsheet, ScanFace, WandSparkles, Award,
  Scale, Megaphone, FileCheck, BookOpen, Wallet,
} from 'lucide-react'

const MAP = {
  // navigation (names used by Layout and the dashboards)
  dashboard: LayoutDashboard, users: Users, bank: Library, exams: FileText, live: Eye, submissions: ClipboardCheck,
  attendance: UserCheck, reports: BarChart3, organization: Building2, settings: Settings, logout: LogOut, sun: Sun,
  moon: Moon, menu: Menu, card: IdCard, guest: UserRound, companies: Building, candidates: Users, pulse: Activity,
  alert: TriangleAlert, inbox: Inbox, question: CircleHelp, bell: Bell, eye: Eye, edit: Pencil, copy: Copy,
  folder: Folder, survey: ClipboardList, interview: Mic, trash: Trash2, grid: LayoutGrid, mail: Mail,
  paperclip: Paperclip, lock: Lock, shield: Shield, target: Target, cap: GraduationCap, list: List, psych: Brain,
  download: Download, upload: Upload, check: Check, 'grip': GripVertical, 'globe': Globe, 'search': Search, filter: ListFilter, briefcase: Briefcase, 'map-pin': MapPin, calendar: Calendar, plus: Plus,
  // inline icons used in page content
  camera: Camera, 'camera-off': CameraOff, monitor: Monitor, sparkles: Sparkles, sparkle: Sparkle, key: KeyRound,
  timer: Timer, clock: Clock, hourglass: Hourglass, lightbulb: Lightbulb, ban: Ban, calculator: Calculator, flag: Flag,
  keyboard: Keyboard, printer: Printer, 'check-circle': CircleCheck, 'check-square': SquareCheck, 'x-circle': CircleX,
  'alert-circle': CircleAlert, x: X, star: Star, 'trending-down': TrendingDown, trophy: Trophy, 'shield-alert': ShieldAlert,
  pause: Pause, play: Play, 'file-text': FileText, file: FileText, notebook: NotebookPen, 'folder-open': FolderOpen,
  phone: Phone, 'life-buoy': LifeBuoy, hand: Hand, 'external-link': ExternalLink, refresh: RotateCcw, undo: Undo2,
  send: Send, 'arrow-left': ArrowLeft, 'arrow-right': ArrowRight, 'arrow-up': ArrowUp, 'arrow-down': ArrowDown,
  'chevron-down': ChevronDown, message: MessageSquare, 'bar-chart': BarChart3, spreadsheet: FileSpreadsheet,
  face: ScanFace, wand: WandSparkles, award: Award, 'list-checks': ListChecks, scale: Scale, megaphone: Megaphone,
  'file-check': FileCheck, pencil: Pencil, help: LifeBuoy, book: BookOpen, wallet: Wallet,
}

export const ICON_NAMES = Object.keys(MAP)

export default function Icon({ name, size = 18, className = '', ...rest }) {
  const C = MAP[name] || CircleHelp
  return <C size={size} strokeWidth={2} className={`ico${className ? ' ' + className : ''}`} aria-hidden="true" focusable="false" {...rest} />
}
