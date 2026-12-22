/**
 * Promptuary icon wrapper over IconPark (@icon-park/react, Apache-2.0).
 * Components import icons from here, never from the library, so the blog
 * draws icons the same way as every other Promptuary app.
 *
 * Size picks the style: 16px and larger are multi-colour; smaller icons are
 * two-tone. The colour slots map to tokens in styles/promptuary.css.
 */
import { createElement, type ComponentType, type CSSProperties } from 'react';
import {
  Search as ParkSearch,
  Close as ParkClose,
  Sun as ParkSun,
  Moon as ParkMoon,
  BookOpen as ParkBook,
  HamburgerButton as ParkMenu,
  Time as ParkClock,
  LinkOne as ParkLink,
  ShareTwo as ParkExternal,
  ArrowRight as ParkArrowRight,
  ArrowLeft as ParkArrowLeft,
  Github as ParkGithub,
  Peoples as ParkLinkedin,
  Earth as ParkGlobe,
  Copy as ParkCopy,
  Check as ParkCheck,
  Attention as ParkWarning,
  FontSize as ParkFontSize,
  Star as ParkStar,
  Notes as ParkNotes,
  Write as ParkWrite,
  Brain as ParkBrain,
  Robot as ParkRobot,
  Chip as ParkChip,
  CodeComputer as ParkCode,
  Fire as ParkFire,
  Rss as ParkRss,
  Calendar as ParkCalendar,
  ListView as ParkList,
  Quote as ParkQuote,
  Lightning as ParkLightning,
  Magic as ParkMagic,
  ArrowUp as ParkArrowUp,
  Command as ParkCommand,
  Shield as ParkShield,
  SettingTwo as ParkSettings,
  Platte as ParkPalette,
  Translate as ParkTranslate,
  VolumeNotice as ParkVolume,
  PlayOne as ParkPlay,
  PauseOne as ParkPause,
  History as ParkHistory,
  Refresh as ParkRefresh,
  TextStyle as ParkText,
  Contrast as ParkContrast,
  Download as ParkDownload,
  Bookmark as ParkBookmark,
  Lock as ParkLock,
  AutoWidth as ParkWidth,
  Eyes as ParkEye,
  Computer as ParkDevice,
  Help as ParkHelp,
  Info as ParkInfo,
  HardDisk as ParkStorage,
  DownloadComputer as ParkApp,
  Upload as ParkUpload,
  Tag as ParkTag,
  Delete as ParkTrash,
} from '@icon-park/react';

const SLOTS = ['#0a0b01', '#0a0b02', '#0a0b03', '#0a0b04']; // outer stroke, outer fill, inner stroke, inner fill
const LARGE_ICON = 16;

type IconTheme = 'outline' | 'filled' | 'two-tone' | 'multi-color';

export interface IconProps {
  size?: number;
  variant?: IconTheme;
  className?: string;
  style?: CSSProperties;
  strokeWidth?: number;
}

// IconPark's own prop types are loose; this keeps the wrapper typed at the edges.
export type Icon = ComponentType<IconProps>;
type ParkComponent = ComponentType<Record<string, unknown>>;

function make(ParkIcon: unknown, name: string) {
  function Icon({ size = 18, variant, className, style, strokeWidth }: IconProps) {
    const theme: IconTheme = variant ?? (size >= LARGE_ICON ? 'multi-color' : 'two-tone');
    return createElement(ParkIcon as ParkComponent, {
      theme,
      size,
      fill: SLOTS,
      strokeWidth: strokeWidth ?? 4,
      className: `ip ip-${theme}${className ? ` ${className}` : ''}`,
      style,
      'aria-hidden': true, // decorative: the control carries the label
    });
  }
  Icon.displayName = name;
  return Icon;
}

export const Search = make(ParkSearch, 'Search');
export const X = make(ParkClose, 'X');
export const Sun = make(ParkSun, 'Sun');
export const Moon = make(ParkMoon, 'Moon');
export const Book = make(ParkBook, 'Book');
export const Menu = make(ParkMenu, 'Menu');
export const Clock = make(ParkClock, 'Clock');
export const Link = make(ParkLink, 'Link');
export const External = make(ParkExternal, 'External');
export const ArrowRight = make(ParkArrowRight, 'ArrowRight');
export const ArrowLeft = make(ParkArrowLeft, 'ArrowLeft');
export const Github = make(ParkGithub, 'Github');
export const Linkedin = make(ParkLinkedin, 'Linkedin');
export const Globe = make(ParkGlobe, 'Globe');
export const Copy = make(ParkCopy, 'Copy');
export const Check = make(ParkCheck, 'Check');
export const Warning = make(ParkWarning, 'Warning');
export const FontSize = make(ParkFontSize, 'FontSize');
export const Star = make(ParkStar, 'Star');
export const Notes = make(ParkNotes, 'Notes');
export const Write = make(ParkWrite, 'Write');
export const Brain = make(ParkBrain, 'Brain');
export const Robot = make(ParkRobot, 'Robot');
export const Chip = make(ParkChip, 'Chip');
export const Code = make(ParkCode, 'Code');
export const Fire = make(ParkFire, 'Fire');
export const Rss = make(ParkRss, 'Rss');
export const Calendar = make(ParkCalendar, 'Calendar');
export const List = make(ParkList, 'List');
export const Quote = make(ParkQuote, 'Quote');
export const Lightning = make(ParkLightning, 'Lightning');
export const Sparkles = make(ParkMagic, 'Sparkles');
export const ArrowUp = make(ParkArrowUp, 'ArrowUp');
export const Command = make(ParkCommand, 'Command');
export const Shield = make(ParkShield, 'Shield');
export const Settings = make(ParkSettings, 'Settings');
export const Palette = make(ParkPalette, 'Palette');
export const Translate = make(ParkTranslate, 'Translate');
export const Volume = make(ParkVolume, 'Volume');
export const Play = make(ParkPlay, 'Play');
export const Pause = make(ParkPause, 'Pause');
export const History = make(ParkHistory, 'History');
export const Refresh = make(ParkRefresh, 'Refresh');
export const TextStyle = make(ParkText, 'TextStyle');
export const Contrast = make(ParkContrast, 'Contrast');
export const Trash = make(ParkTrash, 'Trash');
export const Download = make(ParkDownload, 'Download');
export const Bookmark = make(ParkBookmark, 'Bookmark');
export const Lock = make(ParkLock, 'Lock');
export const Width = make(ParkWidth, 'Width');
export const Eye = make(ParkEye, 'Eye');
export const Device = make(ParkDevice, 'Device');
export const Help = make(ParkHelp, 'Help');
export const Info = make(ParkInfo, 'Info');
export const Storage = make(ParkStorage, 'Storage');
export const App = make(ParkApp, 'App');
export const Upload = make(ParkUpload, 'Upload');
export const Tag = make(ParkTag, 'Tag');
