/**
 * dexrs 命令定义与参数 schema（i18n 键引用，渲染时经 t() 翻译）。
 */

import { t } from "./i18n";

export type FieldType = "text" | "select" | "toggle" | "textarea";

export interface Field {
  key: string;
  /** 标签的 i18n 键 */
  labelKey: string;
  type: FieldType;
  /** 值型字段对应的 CLI flag */
  arg?: string;
  /** [值, 标签 i18n 键] */
  options?: [string, string][];
  placeholderKey?: string;
  hintKey?: string;
}

export interface CommandDef {
  id: string;
  /** 名称 i18n 键；未提供时直接显示命令 id */
  nameKey?: string;
  descKey: string;
  /** 需要输出目录的命令，指定对应 flag */
  outputArg?: string;
  /** 不需要输入文件的命令（如 plugins） */
  noInput?: boolean;
  fields: Field[];
}

export const COMMANDS: CommandDef[] = [
  {
    id: "info",
    nameKey: undefined,
    descKey: "cmd.info.desc",
    fields: [],
  },
  {
    id: "disasm",
    descKey: "cmd.disasm.desc",
    outputArg: "-o",
    fields: [
      {
        key: "class",
        labelKey: "field.class.label",
        type: "text",
        arg: "--class",
        placeholderKey: "field.class.ph",
      },
      {
        key: "offsets",
        labelKey: "field.offsets.label",
        type: "toggle",
        arg: "--offsets",
      },
    ],
  },
  {
    id: "decompile",
    descKey: "cmd.decompile.desc",
    outputArg: "-o",
    fields: [
      {
        key: "class",
        labelKey: "field.class.label",
        type: "text",
        arg: "--class",
        placeholderKey: "field.class.ph",
      },
      {
        key: "target",
        labelKey: "field.target.label",
        type: "select",
        arg: "--target",
        options: [
          ["java", "opt.java"],
          ["kotlin", "opt.kotlin"],
        ],
      },
      {
        key: "plugins",
        labelKey: "field.plugins.label",
        type: "select",
        arg: "--plugins",
        options: [
          ["string-decrypt,cfg-deobf,smart-naming", "opt.plugins.all"],
          ["string-decrypt", "opt.plugins.sd"],
          ["cfg-deobf", "opt.plugins.cfg"],
          ["smart-naming", "opt.plugins.sn"],
          ["", "opt.plugins.none"],
        ],
      },
      {
        key: "resolve",
        labelKey: "field.resolve.label",
        type: "toggle",
        arg: "--resolve-resources",
      },
    ],
  },
  {
    id: "unpack",
    descKey: "cmd.unpack.desc",
    outputArg: "-o",
    fields: [
      {
        key: "preset",
        labelKey: "field.preset.label",
        type: "select",
        arg: "--preset",
        options: [
          ["dexguard", "opt.preset.dexguard"],
          ["", "opt.preset.none"],
        ],
      },
      {
        key: "runidbg",
        labelKey: "field.runidbg.label",
        type: "toggle",
        arg: "--runidbg",
      },
    ],
  },
  {
    id: "export",
    descKey: "cmd.export.desc",
    outputArg: "-o",
    fields: [
      {
        key: "target",
        labelKey: "field.target.label",
        type: "select",
        arg: "--target",
        options: [
          ["kotlin", "opt.kotlin"],
          ["java", "opt.java"],
        ],
      },
      {
        key: "stripped",
        labelKey: "field.stripped.label",
        type: "select",
        arg: "--kotlin-stripped",
        options: [
          ["off", "off"],
          ["auto", "auto"],
          ["all", "all"],
        ],
      },
    ],
  },
  {
    id: "plugins",
    descKey: "cmd.plugins.desc",
    noInput: true,
    fields: [],
  },
  {
    id: "eval",
    nameKey: "cmd.eval.name",
    descKey: "cmd.eval.desc",
    fields: [
      {
        key: "extra",
        labelKey: "field.evalExtra.label",
        type: "textarea",
        placeholderKey: "field.evalExtra.ph",
        hintKey: "step3.advanced.hint",
      },
    ],
  },
];

export function commandName(cmd: CommandDef): string {
  return cmd.nameKey ? t(cmd.nameKey) : cmd.id;
}

export interface ParamValues {
  [key: string]: string | boolean;
}

/** shell 风格分词：支持 "..." 与 '...' 包裹含空格参数 */
export function tokenize(input: string): string[] {
  const out: string[] = [];
  let cur = "";
  let quote: '"' | "'" | null = null;
  let has = false;
  for (let i = 0; i < input.length; i++) {
    const ch = input[i];
    if (quote) {
      if (ch === quote) {
        quote = null;
      } else {
        cur += ch;
      }
    } else if (ch === '"' || ch === "'") {
      quote = ch;
      has = true;
    } else if (/\s/.test(ch)) {
      if (cur.length > 0 || has) out.push(cur);
      cur = "";
      has = false;
    } else {
      cur += ch;
    }
  }
  if (cur.length > 0 || has) out.push(cur);
  return out;
}

/** 组装最终传给 dexrs 的参数（不含二进制路径本身） */
export function buildArgs(
  cmd: CommandDef,
  input: string,
  outputDir: string,
  values: ParamValues,
  extra: string,
): string[] {
  const args: string[] = [cmd.id];
  if (!cmd.noInput && input) args.push(input);

  for (const f of cmd.fields) {
    const v = values[f.key];
    if (f.type === "toggle") {
      if (v === true && f.arg) args.push(f.arg);
    } else if (f.type === "select") {
      if (typeof v === "string" && v !== "" && f.arg) args.push(f.arg, v);
    } else if (f.type === "text") {
      if (typeof v === "string" && v.trim() !== "" && f.arg) args.push(f.arg, v.trim());
    }
  }

  if (cmd.outputArg && outputDir) args.push(cmd.outputArg, outputDir);

  // eval 的自由参数
  if (cmd.id === "eval") {
    const ex = String(values["extra"] ?? "");
    args.push(...tokenize(ex));
  }
  // 全局高级参数
  args.push(...tokenize(extra));
  return args;
}

/** 以展示用 shell 风格拼接（引号包裹含空格部分） */
export function argsToShell(bin: string, args: string[]): string {
  const q = (s: string) => (/[\s"'\\]/.test(s) ? `'${s.replace(/'/g, "'\\''")}'` : s);
  return [bin, ...args].map(q).join(" ");
}
