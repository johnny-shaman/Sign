// Direct code generation from SNIR, leaving LLVM (2026-12-24).
//
// Shinichi: "code generation next. Leaving LLVM, maybe."
// Boundary before this slice: tree -> SNIR (Forth word stream)
// -> pin-closed seats only drop to typed LLVM, open seats ride
// as Cell. This module asks whether the word stream can go
// straight to machine code, with pins deciding per word whether
// the seat is typed (unboxed payload arithmetic) or carried as
// a tagged Cell (dispatch, survival law).
//
// Target choice: x86-64 first. It is the host here, so value
// agreement and speed are measured on real execution, with no
// qemu and no cross linker in the denominator. AArch64 is
// countersign's target and WASM is already an output target;
// both can follow once the word->machine shape is measured.
// The assembler/linker are GNU as/ld (not LLVM); emitting ELF
// bytes directly is a later slice, named as such.
//
// Cell layout (both targets, so the comparison is honest):
// 16 bytes, payload i64 + tag i64. Tag 0 = void (!_),
// 1 = Int, 2 = list (payload = heap object address;
// object = [len, cell...]). The value stack is its own
// region pointed to by %rbx; the hardware stack carries only
// return addresses, as in the SNIR return-stack reading.
//
// Vocabulary extension beyond snir.ts, named: SUB, LT, DROP
// (needed for a fib bench cell). SUB/LT on void give void;
// only ADD carries the survival law 7 + !_ = 7 here.

import type { ForthProgram, Seat, Word } from "./snir.js";

// Local seat extension: list-of-lists and known-void seats.
// snir.ts Seat has Int / [Int ~Int] / Cell; codegen needs to
// tell "known void, dispatch but proven" from "open Cell".
export type SeatX = Seat | "[[Int]]" | "Void" | "MaybeInt";

export interface Pin {
  in: SeatX[];
  out: SeatX[];
}

export interface EmitResult {
  text: string;
  open: string[]; // named open seats, stream order
  typedWords: number; // words emitted on the typed (pin) path
  cellWords: number; // words emitted on the Cell-carry path
}

type Mode = "typed" | "cell" | "na";

interface Annotated {
  word: Word;
  mode: Mode;
}

// Seat simulation over one stream. Branch joins widen to Cell
// when the two sides disagree; a word after RET/HALT is only
// reachable through a recorded JZ target snapshot.
function annotate(
  words: Word[],
  entry: SeatX[],
  pins: Map<string, Pin>,
  open: string[],
  where: string,
): Annotated[] {
  const out: Annotated[] = [];
  let stack: SeatX[] = [...entry];
  let reachable = true;
  const snapshots = new Map<number, SeatX[]>();
  // Int joined with known-void is the comparison witness
  // seat: present-or-!_, still proven, not an open Cell.
  const widen = (a: SeatX, b: SeatX): SeatX => {
    if (a === b) return a;
    const pair = [a, b].sort().join("|");
    if (pair === "Int|Void" || pair === "Int|MaybeInt" ||
        pair === "MaybeInt|Void") return "MaybeInt";
    return "Cell";
  };

  words.forEach((word, i) => {
    const snap = snapshots.get(i);
    if (snap) {
      stack = reachable && stack.length === snap.length
        ? stack.map((s, j) => widen(s, snap[j] as SeatX))
        : [...snap];
      reachable = true;
    }
    const [op, arg] = word;
    let mode: Mode = "na";
    const pop = (): SeatX => stack.pop() ?? "Cell";
    if (op === "LIT") stack.push("Int");
    else if (op === "VOID") stack.push("Void");
    else if (op === "NIL") stack.push("[Int ~Int]");
    else if (op === "LIST") {
      const n = arg as number;
      const items = stack.splice(stack.length - n, n);
      if (items.every((s) => s === "Int")) stack.push("[Int ~Int]");
      else if (items.every((s) => s === "[Int ~Int]")) stack.push("[[Int]]");
      else {
        if (items.some((s) => s === "Cell")) {
          open.push(`${where}: LIST of open cell`);
        }
        stack.push("Cell");
      }
    } else if (op === "DUP") stack.push(stack[stack.length - 1] ?? "Cell");
    else if (op === "SWAP") {
      const a = pop(); const b = pop(); stack.push(a, b);
    } else if (op === "DROP") pop();
    else if (op === "HEAD") {
      const s = pop();
      if (s === "[Int ~Int]") { stack.push("Int"); mode = "typed"; }
      else if (s === "[[Int]]") { stack.push("[Int ~Int]"); mode = "typed"; }
      else { open.push(`${where}: HEAD of ${s}`); stack.push("Cell"); mode = "cell"; }
    } else if (op === "TAIL") {
      const s = pop();
      if (s === "[Int ~Int]" || s === "[[Int]]") { stack.push(s); mode = "typed"; }
      else { open.push(`${where}: TAIL of ${s}`); stack.push("Cell"); mode = "cell"; }
    } else if (op === "EMPTY") {
      const s = pop();
      if (s === "[Int ~Int]" || s === "[[Int]]") mode = "typed";
      else { open.push(`${where}: EMPTY of ${s}`); mode = "cell"; }
      stack.push("Int");
    } else if (op === "ADD" || op === "SUB" || op === "LT" || op === "MUL" || op === "EQ") {
      const b = pop(); const a = pop();
      if (a === "Int" && b === "Int") { stack.push("Int"); mode = "typed"; }
      else if (op === "ADD" && ((a === "Int" && (b === "Void" || b === "MaybeInt")) ||
               ((a === "Void" || a === "MaybeInt") && b === "Int"))) {
        // Survival law: known void, Cell dispatch, proven Int.
        stack.push("Int"); mode = "cell";
      } else {
        open.push(`${where}: ${op} consumes open cell (${a}, ${b})`);
        stack.push("Cell"); mode = "cell";
      }
    } else if (op === "PICK") {
      stack.push(stack[stack.length - 1 - (arg as number)] ?? "Cell");
    } else if (op === "SLIDE") {
      const top = pop();
      stack.splice(stack.length - (arg as number), arg as number);
      stack.push(top);
    } else if (op === "PRESENT") {
      const s = pop();
      mode = s === "Cell" ? "cell" : "typed";
      if (s === "Cell") open.push(`${where}: PRESENT of open cell`);
      stack.push("Int");
    } else if (op === "GET") {
      const idx = pop(); const s = pop();
      if ((s === "[Int ~Int]" || s === "[[Int]]") && idx === "Int") {
        stack.push(s === "[Int ~Int]" ? "Int" : "[Int ~Int]"); mode = "typed";
      } else {
        open.push(`${where}: GET of ${s} by ${idx}`);
        stack.push("Cell"); mode = "cell";
      }
    } else if (op === "JMP") {
      const target = arg as number;
      const prev = snapshots.get(target);
      snapshots.set(target, prev && prev.length === stack.length
        ? prev.map((p2, j) => widen(p2, stack[j] as SeatX))
        : [...stack]);
      reachable = false;
    } else if (op === "EMIT") {
      const s = stack[stack.length - 1] ?? "Cell";
      if (s === "Int") mode = "typed";
      else { open.push(`${where}: EMIT of ${s}`); mode = "cell"; }
    } else if (op === "JZ") {
      const s = pop();
      if (s === "Int") mode = "typed";
      else { open.push(`${where}: JZ on ${s}`); mode = "cell"; }
      const target = arg as number;
      const prev = snapshots.get(target);
      snapshots.set(target, prev && prev.length === stack.length
        ? prev.map((p, j) => widen(p, stack[j] as SeatX))
        : [...stack]);
    } else if (op === "CALL") {
      const pin = pins.get(arg as string);
      if (!pin) {
        open.push(`${where}: CALL ${String(arg)} unpinned`);
        pop(); stack.push("Cell"); mode = "cell";
      } else {
        for (let j = pin.in.length - 1; j >= 0; j--) {
          const got = pop();
          if (pin.in[j] !== "Cell" && got !== pin.in[j]) {
            open.push(
              `${where}: CALL ${String(arg)} seat ${j} want ` +
              `${pin.in[j]} got ${got}`);
          }
        }
        stack.push(...pin.out); mode = "typed";
      }
    } else if (op === "RET" || op === "HALT") {
      reachable = false;
    } else {
      open.push(`${where}: unknown word ${op}`);
    }
    out.push({ word, mode });
  });
  return out;
}

function annotateProgram(
  prog: ForthProgram,
  pins: Map<string, Pin>,
): { main: Annotated[]; defs: Map<string, Annotated[]>; open: string[] } {
  const open: string[] = [];
  const defs = new Map<string, Annotated[]>();
  for (const [name, body] of prog.defs) {
    const pin = pins.get(name);
    const entry: SeatX[] = pin ? [...pin.in] : ["Cell"];
    if (!pin) open.push(`def ${name} unpinned, entry seat assumed Cell`);
    defs.set(name, annotate(body, entry, pins, open, name));
  }
  const main = annotate(prog.words, [], pins, open, "main");
  return { main, defs, open };
}

function counts(all: Annotated[][]): { typedWords: number; cellWords: number } {
  let typedWords = 0; let cellWords = 0;
  for (const stream of all) {
    for (const a of stream) {
      if (a.mode === "typed") typedWords++;
      else if (a.mode === "cell") cellWords++;
    }
  }
  return { typedWords, cellWords };
}

// ----------------------------------------------------------------
// x86-64 direct emission (GNU as syntax, ld, no libc).
// %rbx = value-stack pointer (grows down, 16B cells).
// Top cell at (%rbx), second at 16(%rbx).
export function emitX64(
  prog: ForthProgram,
  pins: Map<string, Pin>,
): EmitResult {
  const { main, defs, open } = annotateProgram(prog, pins);
  let uid = 0;
  const lines: string[] = [
    "# SNIR -> x86-64 direct (no LLVM). Cell = payload+tag, %rbx = vsp.",
    "\t.text",
    "\t.globl _start",
    "_start:",
    "\tleaq vstack_top(%rip), %rbx",
  ];
  const emitStream = (stream: Annotated[], prefix: string): void => {
    stream.forEach(({ word, mode }, i) => {
      const [op, arg] = word;
      lines.push(`${prefix}_${i}:`);
      const u = uid++;
      if (op === "LIT") {
        lines.push("\tsubq $16, %rbx", `\tmovq $${arg as number}, (%rbx)`,
          "\tmovq $1, 8(%rbx)");
      } else if (op === "VOID") {
        lines.push("\tsubq $16, %rbx", "\tmovq $0, (%rbx)",
          "\tmovq $0, 8(%rbx)");
      } else if (op === "NIL") {
        lines.push("\tmovl $0, %edi", "\tcall list_new");
      } else if (op === "LIST") {
        lines.push(`\tmovl $${arg as number}, %edi`, "\tcall list_new");
      } else if (op === "DUP") {
        lines.push("\tmovq (%rbx), %rax", "\tmovq 8(%rbx), %rcx",
          "\tsubq $16, %rbx", "\tmovq %rax, (%rbx)", "\tmovq %rcx, 8(%rbx)");
      } else if (op === "SWAP") {
        lines.push("\tmovq (%rbx), %rax", "\tmovq 8(%rbx), %rcx",
          "\tmovq 16(%rbx), %rdx", "\tmovq 24(%rbx), %rsi",
          "\tmovq %rdx, (%rbx)", "\tmovq %rsi, 8(%rbx)",
          "\tmovq %rax, 16(%rbx)", "\tmovq %rcx, 24(%rbx)");
      } else if (op === "DROP") {
        lines.push("\taddq $16, %rbx");
      } else if (op === "HEAD") {
        lines.push(
          "\tcmpq $2, 8(%rbx)", `\tjne .Lvoid${u}`,
          "\tmovq (%rbx), %rax", "\tcmpq $0, (%rax)", `\tje .Lvoid${u}`,
          "\tmovq 16(%rax), %rcx", "\tmovq 24(%rax), %rdx",
          "\tmovq %rcx, (%rbx)", "\tmovq %rdx, 8(%rbx)", `\tjmp .Ldone${u}`,
          `.Lvoid${u}:`, "\tmovq $0, (%rbx)", "\tmovq $0, 8(%rbx)",
          `.Ldone${u}:`);
      } else if (op === "TAIL") {
        lines.push("\tcall tail_cell");
      } else if (op === "EMPTY") {
        lines.push(
          "\txorl %ecx, %ecx", "\tcmpq $2, 8(%rbx)", `\tjne .Ldone${u}`,
          "\tmovq (%rbx), %rax", "\tcmpq $0, (%rax)", `\tjne .Ldone${u}`,
          "\tmovl $1, %ecx", `.Ldone${u}:`,
          "\tmovq %rcx, (%rbx)", "\tmovq $1, 8(%rbx)");
      } else if (op === "ADD" || op === "SUB" || op === "LT" || op === "MUL" || op === "EQ") {
        if (mode === "typed") {
          // Pin-closed seat: payload arithmetic only, tag is
          // known Int and rewritten as a constant.
          lines.push("\tmovq 16(%rbx), %rax");
          if (op === "ADD") lines.push("\taddq (%rbx), %rax");
          else if (op === "SUB") lines.push("\tsubq (%rbx), %rax");
          else if (op === "MUL") lines.push("\timulq (%rbx), %rax");
          else if (op === "EQ") lines.push("\tcmpq (%rbx), %rax", "\tsete %al",
            "\tmovzbq %al, %rax");
          else lines.push("\tcmpq (%rbx), %rax", "\tsetl %al",
            "\tmovzbq %al, %rax");
          lines.push("\taddq $16, %rbx", "\tmovq %rax, (%rbx)",
            "\tmovq $1, 8(%rbx)");
        } else {
          const code = op === "ADD" ? 0 : op === "SUB" ? 1 : op === "LT" ? 2 : op === "MUL" ? 3 : 4;
          lines.push(`\tmovl $${code}, %edi`, "\tcall arith_cell");
        }
      } else if (op === "PICK") {
        const off = (arg as number) * 16;
        lines.push(`\tmovq ${off}(%rbx), %rax`, `\tmovq ${off + 8}(%rbx), %rcx`,
          "\tsubq $16, %rbx", "\tmovq %rax, (%rbx)", "\tmovq %rcx, 8(%rbx)");
      } else if (op === "SLIDE") {
        const n = arg as number;
        lines.push("\tmovq (%rbx), %rax", "\tmovq 8(%rbx), %rcx",
          `\taddq $${n * 16}, %rbx`, "\tmovq %rax, (%rbx)", "\tmovq %rcx, 8(%rbx)");
      } else if (op === "PRESENT") {
        lines.push("\txorl %ecx, %ecx", "\tcmpq $0, 8(%rbx)",
          `\tje .Ldone${u}`, "\tmovl $1, %ecx", `.Ldone${u}:`,
          "\tmovq %rcx, (%rbx)", "\tmovq $1, 8(%rbx)");
      } else if (op === "GET") {
        lines.push("\tcall get_cell");
      } else if (op === "JMP") {
        lines.push(`\tjmp ${prefix}_${arg as number}`);
      } else if (op === "EMIT") {
        lines.push("\tcall emit_cell");
      } else if (op === "JZ") {
        if (mode === "typed") {
          lines.push("\tmovq (%rbx), %rax", "\taddq $16, %rbx",
            "\ttestq %rax, %rax", `\tje ${prefix}_${arg as number}`);
        } else {
          lines.push("\tmovq (%rbx), %rax", "\tmovq 8(%rbx), %rcx",
            "\taddq $16, %rbx", "\tcmpq $1, %rcx", `\tjne .Ldone${u}`,
            "\ttestq %rax, %rax", `\tje ${prefix}_${arg as number}`,
            `.Ldone${u}:`);
        }
      } else if (op === "CALL") {
        lines.push(`\tcall def_${arg as string}`);
      } else if (op === "RET") {
        lines.push("\tret");
      } else if (op === "HALT") {
        lines.push("\txorl %edi, %edi", "\tcmpq $1, 8(%rbx)",
          `\tjne .Ldone${u}`, "\tmovq (%rbx), %rdi", `.Ldone${u}:`,
          "\tmovl $60, %eax", "\tsyscall");
      } else {
        lines.push(`\t# unknown word ${op}: named refusal at runtime`,
          "\tmovl $97, %edi", "\tmovl $60, %eax", "\tsyscall");
      }
    });
  };
  emitStream(main, "main");
  for (const [name, stream] of defs) {
    lines.push(`def_${name}:`);
    emitStream(stream, `def_${name}`);
  }
  lines.push(X64_RUNTIME);
  const c = counts([main, ...defs.values()]);
  return { text: lines.join("\n") + "\n", open, ...c };
}

const X64_RUNTIME = `
# ---- runtime helpers (emitted once) ----
# alloc: %rdi = bytes -> %rax = ptr. Bump arena, overflow exits 99.
alloc:
	movq heap_ptr(%rip), %rax
	movq %rdi, %rcx
	addq $15, %rcx
	andq $-16, %rcx
	addq %rax, %rcx
	leaq arena_end(%rip), %rdx
	cmpq %rdx, %rcx
	ja .Loom
	movq %rcx, heap_ptr(%rip)
	ret
.Loom:
	movl $99, %edi
	movl $60, %eax
	syscall
# list_new: %edi = n. Pop n cells, push one list cell.
list_new:
	pushq %r12
	pushq %r13
	movl %edi, %r12d
	leaq 1(%r12), %rdi
	shlq $4, %rdi
	call alloc
	movq %rax, %r13
	movq %r12, (%r13)
	xorl %ecx, %ecx
.Llist_loop:
	cmpq %r12, %rcx
	jae .Llist_done
	movq %r12, %rax
	subq %rcx, %rax
	decq %rax
	shlq $4, %rax
	movq (%rbx,%rax), %rdx
	movq 8(%rbx,%rax), %rsi
	movq %rcx, %rax
	shlq $4, %rax
	movq %rdx, 16(%r13,%rax)
	movq %rsi, 24(%r13,%rax)
	incq %rcx
	jmp .Llist_loop
.Llist_done:
	movq %r12, %rax
	shlq $4, %rax
	addq %rax, %rbx
	subq $16, %rbx
	movq %r13, (%rbx)
	movq $2, 8(%rbx)
	popq %r13
	popq %r12
	ret
# tail_cell: top cell in place. Non-list -> void, [] -> [].
tail_cell:
	cmpq $2, 8(%rbx)
	jne .Ltail_void
	pushq %r12
	pushq %r13
	movq (%rbx), %r12
	movq (%r12), %rax
	testq %rax, %rax
	jz .Ltail_empty
	movq %rax, %rdi
	shlq $4, %rdi
	call alloc
	movq %rax, %r13
	movq (%r12), %rax
	decq %rax
	movq %rax, (%r13)
	xorl %ecx, %ecx
.Ltail_loop:
	cmpq (%r13), %rcx
	jae .Ltail_done
	movq %rcx, %rax
	shlq $4, %rax
	movq 32(%r12,%rax), %rdx
	movq 40(%r12,%rax), %rsi
	movq %rdx, 16(%r13,%rax)
	movq %rsi, 24(%r13,%rax)
	incq %rcx
	jmp .Ltail_loop
.Ltail_done:
	movq %r13, (%rbx)
	movq $2, 8(%rbx)
	popq %r13
	popq %r12
	ret
.Ltail_empty:
	movl $16, %edi
	call alloc
	movq $0, (%rax)
	movq %rax, (%rbx)
	movq $2, 8(%rbx)
	popq %r13
	popq %r12
	ret
.Ltail_void:
	movq $0, (%rbx)
	movq $0, 8(%rbx)
	ret
# arith_cell: %edi = 0 add (survival), 1 sub, 2 lt.
# Pop b, a; push result. Open seats ride as tagged Cells.
arith_cell:
	movq (%rbx), %rax
	movq 8(%rbx), %rcx
	movq 16(%rbx), %rdx
	movq 24(%rbx), %rsi
	addq $16, %rbx
	cmpl $0, %edi
	jne .Larith_notadd
	cmpq $0, %rsi
	je .Larith_b
	cmpq $0, %rcx
	je .Larith_a
.Larith_notadd:
	cmpq $1, %rsi
	jne .Larith_void
	cmpq $1, %rcx
	jne .Larith_void
	cmpl $1, %edi
	je .Larith_sub
	cmpl $2, %edi
	je .Larith_lt
	cmpl $3, %edi
	je .Larith_mul
	cmpl $4, %edi
	je .Larith_eq
	addq %rax, %rdx
	jmp .Larith_int
.Larith_mul:
	imulq %rax, %rdx
	jmp .Larith_int
.Larith_eq:
	cmpq %rax, %rdx
	sete %dl
	movzbq %dl, %rdx
	jmp .Larith_int
.Larith_sub:
	subq %rax, %rdx
	jmp .Larith_int
.Larith_lt:
	cmpq %rax, %rdx
	setl %dl
	movzbq %dl, %rdx
.Larith_int:
	movq %rdx, (%rbx)
	movq $1, 8(%rbx)
	ret
.Larith_a:
	movq %rdx, (%rbx)
	movq %rsi, 8(%rbx)
	ret
.Larith_b:
	movq %rax, (%rbx)
	movq %rcx, 8(%rbx)
	ret
.Larith_void:
	movq $0, (%rbx)
	movq $0, 8(%rbx)
	ret
# get_cell: pop idx, list; push element or void.
get_cell:
	movq (%rbx), %rax
	movq 8(%rbx), %rcx
	movq 16(%rbx), %rdx
	movq 24(%rbx), %rsi
	addq $16, %rbx
	cmpq $2, %rsi
	jne .Lget_void
	cmpq $1, %rcx
	jne .Lget_void
	testq %rax, %rax
	js .Lget_void
	cmpq (%rdx), %rax
	jae .Lget_void
	shlq $4, %rax
	movq 16(%rdx,%rax), %rcx
	movq 24(%rdx,%rax), %rsi
	movq %rcx, (%rbx)
	movq %rsi, 8(%rbx)
	ret
.Lget_void:
	movq $0, (%rbx)
	movq $0, 8(%rbx)
	ret
# emit_cell: # writes once; value stays. Non-Int writes nothing.
emit_cell:
	cmpq $1, 8(%rbx)
	jne .Lemit_done
	movq (%rbx), %rdi
	jmp print_int
.Lemit_done:
	ret
# print_int: %rdi signed decimal + newline, write(1). Keeps %rbx.
print_int:
	subq $40, %rsp
	movq %rdi, %rax
	leaq 39(%rsp), %rcx
	movb $10, (%rcx)
	xorl %r8d, %r8d
	testq %rax, %rax
	jns .Lprint_digits
	negq %rax
	movl $1, %r8d
.Lprint_digits:
	movq $10, %r9
.Lprint_loop:
	xorl %edx, %edx
	divq %r9
	addb $48, %dl
	decq %rcx
	movb %dl, (%rcx)
	testq %rax, %rax
	jnz .Lprint_loop
	testl %r8d, %r8d
	jz .Lprint_write
	decq %rcx
	movb $45, (%rcx)
.Lprint_write:
	leaq 40(%rsp), %rdx
	subq %rcx, %rdx
	movq %rcx, %rsi
	movl $1, %edi
	movl $1, %eax
	syscall
	addq $40, %rsp
	ret
	.data
heap_ptr:
	.quad arena
	.bss
	.align 16
arena:
	.skip 16777216
arena_end:
	.align 16
vstack:
	.skip 1048576
vstack_top:
`;

// ----------------------------------------------------------------
// LLVM IR emission of the same word stream, for value/size/
// speed comparison. Same Cell stack semantics; pinned words
// use payload-only helpers, open words the Cell helpers.
// clang -O2 is the LLVM path being left.
export function emitLlvm(
  prog: ForthProgram,
  pins: Map<string, Pin>,
): EmitResult {
  const { main, defs, open } = annotateProgram(prog, pins);
  const lines: string[] = [LLVM_RUNTIME];
  const emitStream = (
    stream: Annotated[], prefix: string, isMain: boolean,
  ): void => {
    stream.forEach(({ word, mode }, i) => {
      const [op, arg] = word;
      lines.push(`${prefix}_${i}:`);
      const next = `${prefix}_${i + 1}`;
      let terminator = false;
      if (op === "LIT") lines.push(`  call void @push(i64 ${arg as number}, i64 1)`);
      else if (op === "VOID") lines.push("  call void @push(i64 0, i64 0)");
      else if (op === "NIL") lines.push("  call void @list_new(i64 0)");
      else if (op === "LIST") lines.push(`  call void @list_new(i64 ${arg as number})`);
      else if (op === "DUP") lines.push("  call void @dup_cell()");
      else if (op === "SWAP") lines.push("  call void @swap_cell()");
      else if (op === "DROP") lines.push("  call void @drop_cell()");
      else if (op === "HEAD") lines.push("  call void @head_cell()");
      else if (op === "TAIL") lines.push("  call void @tail_cell()");
      else if (op === "EMPTY") lines.push("  call void @empty_cell()");
      else if (op === "ADD" || op === "SUB" || op === "LT" || op === "MUL" || op === "EQ") {
        if (mode === "typed") {
          const h = op === "ADD" ? "add_int" : op === "SUB" ? "sub_int" : "lt_int";
          lines.push(`  call void @${h}()`);
        } else {
          const code = op === "ADD" ? 0 : op === "SUB" ? 1 : op === "LT" ? 2 : op === "MUL" ? 3 : 4;
          lines.push(`  call void @arith_cell(i64 ${code})`);
        }
      } else if (op === "PICK") lines.push(`  call void @pick_cell(i64 ${arg as number})`);
      else if (op === "SLIDE") lines.push(`  call void @slide_cell(i64 ${arg as number})`);
      else if (op === "PRESENT") lines.push("  call void @present_cell()");
      else if (op === "GET") lines.push("  call void @get_cell()");
      else if (op === "JMP") {
        lines.push(`  br label %${prefix}_${arg as number}`);
        terminator = true;
      } else if (op === "EMIT") lines.push("  call void @emit_cell()");
      else if (op === "JZ") {
        lines.push(
          `  %c${i} = call %Cell @pop()`,
          `  %v${i} = extractvalue %Cell %c${i}, 0`,
          `  %t${i} = extractvalue %Cell %c${i}, 1`,
          `  %isint${i} = icmp eq i64 %t${i}, 1`,
          `  %iszero${i} = icmp eq i64 %v${i}, 0`,
          `  %cond${i} = and i1 %isint${i}, %iszero${i}`,
          `  br i1 %cond${i}, label %${prefix}_${arg as number}, label %${next}`);
        terminator = true;
      } else if (op === "CALL") lines.push(`  call void @def_${arg as string}()`);
      else if (op === "RET") { lines.push("  ret void"); terminator = true; }
      else if (op === "HALT" && isMain) {
        lines.push(
          `  %c${i} = call %Cell @pop()`,
          `  %v${i} = extractvalue %Cell %c${i}, 0`,
          `  %t${i} = extractvalue %Cell %c${i}, 1`,
          `  %isint${i} = icmp eq i64 %t${i}, 1`,
          `  %code${i} = select i1 %isint${i}, i64 %v${i}, i64 0`,
          `  %rc${i} = trunc i64 %code${i} to i32`,
          `  ret i32 %rc${i}`);
        terminator = true;
      } else {
        lines.push("  call void @llvm.trap()", "  unreachable");
        terminator = true;
      }
      if (!terminator) lines.push(`  br label %${next}`);
    });
    lines.push(`${prefix}_${stream.length}:`,
      isMain ? "  ret i32 0" : "  ret void");
  };
  lines.push("define i32 @main() {");
  emitStream(main, "main", true);
  lines.push("}");
  for (const [name, stream] of defs) {
    lines.push(`define internal void @def_${name}() {`);
    emitStream(stream, `def_${name}`, false);
    lines.push("}");
  }
  const c = counts([main, ...defs.values()]);
  return { text: lines.join("\n") + "\n", open, ...c };
}

const LLVM_RUNTIME = `
; SNIR -> LLVM IR (comparison path). Cell = {payload, tag}.
%Cell = type { i64, i64 }
@stack = global [4096 x %Cell] zeroinitializer
@sp = global i64 0
@arena = global [16777216 x i8] zeroinitializer
@heap = global i64 0
@fmt = private unnamed_addr constant [6 x i8] c"%lld\\0A\\00"
declare i32 @printf(ptr, ...)
declare void @llvm.trap()

define internal void @push(i64 %v, i64 %t) {
entry:
  %spv = load i64, ptr @sp
  %slot = getelementptr [4096 x %Cell], ptr @stack, i64 0, i64 %spv
  %p0 = getelementptr %Cell, ptr %slot, i32 0, i32 0
  store i64 %v, ptr %p0
  %p1 = getelementptr %Cell, ptr %slot, i32 0, i32 1
  store i64 %t, ptr %p1
  %nsp = add i64 %spv, 1
  store i64 %nsp, ptr @sp
  ret void
}
define internal %Cell @pop() {
entry:
  %spv = load i64, ptr @sp
  %nsp = sub i64 %spv, 1
  store i64 %nsp, ptr @sp
  %slot = getelementptr [4096 x %Cell], ptr @stack, i64 0, i64 %nsp
  %c = load %Cell, ptr %slot
  ret %Cell %c
}
define internal ptr @alloc(i64 %size) {
entry:
  %h = load i64, ptr @heap
  %s15 = add i64 %size, 15
  %aligned = and i64 %s15, -16
  %nh = add i64 %h, %aligned
  store i64 %nh, ptr @heap
  %p = getelementptr [16777216 x i8], ptr @arena, i64 0, i64 %h
  ret ptr %p
}
define internal void @list_new(i64 %n) {
entry:
  %np1 = add i64 %n, 1
  %bytes = mul i64 %np1, 16
  %obj = call ptr @alloc(i64 %bytes)
  store i64 %n, ptr %obj
  %spv = load i64, ptr @sp
  %base = sub i64 %spv, %n
  br label %loop
loop:
  %i = phi i64 [0, %entry], [%ni, %body]
  %done = icmp sge i64 %i, %n
  br i1 %done, label %finish, label %body
body:
  %srcidx = add i64 %base, %i
  %src = getelementptr [4096 x %Cell], ptr @stack, i64 0, i64 %srcidx
  %c = load %Cell, ptr %src
  %off = mul i64 %i, 16
  %doff = add i64 %off, 16
  %dst = getelementptr i8, ptr %obj, i64 %doff
  store %Cell %c, ptr %dst
  %ni = add i64 %i, 1
  br label %loop
finish:
  store i64 %base, ptr @sp
  %addr = ptrtoint ptr %obj to i64
  call void @push(i64 %addr, i64 2)
  ret void
}
define internal void @dup_cell() {
entry:
  %c = call %Cell @pop()
  %v = extractvalue %Cell %c, 0
  %t = extractvalue %Cell %c, 1
  call void @push(i64 %v, i64 %t)
  call void @push(i64 %v, i64 %t)
  ret void
}
define internal void @swap_cell() {
entry:
  %b = call %Cell @pop()
  %a = call %Cell @pop()
  %bv = extractvalue %Cell %b, 0
  %bt = extractvalue %Cell %b, 1
  %av = extractvalue %Cell %a, 0
  %at = extractvalue %Cell %a, 1
  call void @push(i64 %bv, i64 %bt)
  call void @push(i64 %av, i64 %at)
  ret void
}
define internal void @drop_cell() {
entry:
  %c = call %Cell @pop()
  ret void
}
define internal void @head_cell() {
entry:
  %c = call %Cell @pop()
  %v = extractvalue %Cell %c, 0
  %t = extractvalue %Cell %c, 1
  %islist = icmp eq i64 %t, 2
  br i1 %islist, label %list, label %void
list:
  %obj = inttoptr i64 %v to ptr
  %len = load i64, ptr %obj
  %empty = icmp eq i64 %len, 0
  br i1 %empty, label %void, label %have
have:
  %first = getelementptr i8, ptr %obj, i64 16
  %hc = load %Cell, ptr %first
  %hv = extractvalue %Cell %hc, 0
  %ht = extractvalue %Cell %hc, 1
  call void @push(i64 %hv, i64 %ht)
  ret void
void:
  call void @push(i64 0, i64 0)
  ret void
}
define internal void @tail_cell() {
entry:
  %c = call %Cell @pop()
  %v = extractvalue %Cell %c, 0
  %t = extractvalue %Cell %c, 1
  %islist = icmp eq i64 %t, 2
  br i1 %islist, label %list, label %void
list:
  %obj = inttoptr i64 %v to ptr
  %len = load i64, ptr %obj
  %empty = icmp eq i64 %len, 0
  br i1 %empty, label %mkempty, label %have
mkempty:
  %eobj = call ptr @alloc(i64 16)
  store i64 0, ptr %eobj
  %eaddr = ptrtoint ptr %eobj to i64
  call void @push(i64 %eaddr, i64 2)
  ret void
have:
  %bytes = mul i64 %len, 16
  %nobj = call ptr @alloc(i64 %bytes)
  %nlen = sub i64 %len, 1
  store i64 %nlen, ptr %nobj
  br label %loop
loop:
  %i = phi i64 [0, %have], [%ni, %body]
  %done = icmp sge i64 %i, %nlen
  br i1 %done, label %finish, label %body
body:
  %soff0 = mul i64 %i, 16
  %soff = add i64 %soff0, 32
  %src = getelementptr i8, ptr %obj, i64 %soff
  %sc = load %Cell, ptr %src
  %doff = add i64 %soff0, 16
  %dst = getelementptr i8, ptr %nobj, i64 %doff
  store %Cell %sc, ptr %dst
  %ni = add i64 %i, 1
  br label %loop
finish:
  %addr = ptrtoint ptr %nobj to i64
  call void @push(i64 %addr, i64 2)
  ret void
void:
  call void @push(i64 0, i64 0)
  ret void
}
define internal void @empty_cell() {
entry:
  %c = call %Cell @pop()
  %v = extractvalue %Cell %c, 0
  %t = extractvalue %Cell %c, 1
  %islist = icmp eq i64 %t, 2
  br i1 %islist, label %list, label %no
list:
  %obj = inttoptr i64 %v to ptr
  %len = load i64, ptr %obj
  %empty = icmp eq i64 %len, 0
  br i1 %empty, label %yes, label %no
yes:
  call void @push(i64 1, i64 1)
  ret void
no:
  call void @push(i64 0, i64 1)
  ret void
}
define internal void @arith_cell(i64 %op) {
entry:
  %b = call %Cell @pop()
  %a = call %Cell @pop()
  %bv = extractvalue %Cell %b, 0
  %bt = extractvalue %Cell %b, 1
  %av = extractvalue %Cell %a, 0
  %at = extractvalue %Cell %a, 1
  %isadd = icmp eq i64 %op, 0
  %avoid = icmp eq i64 %at, 0
  %bvoid = icmp eq i64 %bt, 0
  %surv_a = and i1 %isadd, %avoid
  br i1 %surv_a, label %pushb, label %checkb
checkb:
  %surv_b = and i1 %isadd, %bvoid
  br i1 %surv_b, label %pusha, label %checkint
checkint:
  %aint = icmp eq i64 %at, 1
  %bint = icmp eq i64 %bt, 1
  %both = and i1 %aint, %bint
  br i1 %both, label %compute, label %void
compute:
  %sum = add i64 %av, %bv
  %diff = sub i64 %av, %bv
  %prod = mul i64 %av, %bv
  %ltb = icmp slt i64 %av, %bv
  %ltv = zext i1 %ltb to i64
  %eqb = icmp eq i64 %av, %bv
  %eqv = zext i1 %eqb to i64
  %issub = icmp eq i64 %op, 1
  %islt = icmp eq i64 %op, 2
  %ismul = icmp eq i64 %op, 3
  %iseq = icmp eq i64 %op, 4
  %r1 = select i1 %issub, i64 %diff, i64 %sum
  %r2 = select i1 %islt, i64 %ltv, i64 %r1
  %r3 = select i1 %ismul, i64 %prod, i64 %r2
  %r = select i1 %iseq, i64 %eqv, i64 %r3
  call void @push(i64 %r, i64 1)
  ret void
pusha:
  call void @push(i64 %av, i64 %at)
  ret void
pushb:
  call void @push(i64 %bv, i64 %bt)
  ret void
void:
  call void @push(i64 0, i64 0)
  ret void
}
define internal void @add_int() {
entry:
  %b = call %Cell @pop()
  %a = call %Cell @pop()
  %bv = extractvalue %Cell %b, 0
  %av = extractvalue %Cell %a, 0
  %r = add i64 %av, %bv
  call void @push(i64 %r, i64 1)
  ret void
}
define internal void @sub_int() {
entry:
  %b = call %Cell @pop()
  %a = call %Cell @pop()
  %bv = extractvalue %Cell %b, 0
  %av = extractvalue %Cell %a, 0
  %r = sub i64 %av, %bv
  call void @push(i64 %r, i64 1)
  ret void
}
define internal void @lt_int() {
entry:
  %b = call %Cell @pop()
  %a = call %Cell @pop()
  %bv = extractvalue %Cell %b, 0
  %av = extractvalue %Cell %a, 0
  %ltb = icmp slt i64 %av, %bv
  %r = zext i1 %ltb to i64
  call void @push(i64 %r, i64 1)
  ret void
}
define internal void @mul_int() {
entry:
  %b = call %Cell @pop()
  %a = call %Cell @pop()
  %bv = extractvalue %Cell %b, 0
  %av = extractvalue %Cell %a, 0
  %r = mul i64 %av, %bv
  call void @push(i64 %r, i64 1)
  ret void
}
define internal void @eq_int() {
entry:
  %b = call %Cell @pop()
  %a = call %Cell @pop()
  %bv = extractvalue %Cell %b, 0
  %av = extractvalue %Cell %a, 0
  %eqb = icmp eq i64 %av, %bv
  %r = zext i1 %eqb to i64
  call void @push(i64 %r, i64 1)
  ret void
}
define internal void @pick_cell(i64 %depth) {
entry:
  %spv = load i64, ptr @sp
  %idx0 = sub i64 %spv, 1
  %idx = sub i64 %idx0, %depth
  %slot = getelementptr [4096 x %Cell], ptr @stack, i64 0, i64 %idx
  %c = load %Cell, ptr %slot
  %v = extractvalue %Cell %c, 0
  %t = extractvalue %Cell %c, 1
  call void @push(i64 %v, i64 %t)
  ret void
}
define internal void @slide_cell(i64 %n) {
entry:
  %c = call %Cell @pop()
  %spv = load i64, ptr @sp
  %nsp = sub i64 %spv, %n
  store i64 %nsp, ptr @sp
  %v = extractvalue %Cell %c, 0
  %t = extractvalue %Cell %c, 1
  call void @push(i64 %v, i64 %t)
  ret void
}
define internal void @present_cell() {
entry:
  %c = call %Cell @pop()
  %t = extractvalue %Cell %c, 1
  %p = icmp ne i64 %t, 0
  %r = zext i1 %p to i64
  call void @push(i64 %r, i64 1)
  ret void
}
define internal void @get_cell() {
entry:
  %idxc = call %Cell @pop()
  %lc = call %Cell @pop()
  %idx = extractvalue %Cell %idxc, 0
  %it = extractvalue %Cell %idxc, 1
  %addr = extractvalue %Cell %lc, 0
  %lt = extractvalue %Cell %lc, 1
  %islist = icmp eq i64 %lt, 2
  %isint = icmp eq i64 %it, 1
  %ok0 = and i1 %islist, %isint
  br i1 %ok0, label %check, label %void
check:
  %obj = inttoptr i64 %addr to ptr
  %len = load i64, ptr %obj
  %nonneg = icmp sge i64 %idx, 0
  %inrange = icmp slt i64 %idx, %len
  %ok = and i1 %nonneg, %inrange
  br i1 %ok, label %have, label %void
have:
  %off0 = mul i64 %idx, 16
  %off = add i64 %off0, 16
  %src = getelementptr i8, ptr %obj, i64 %off
  %c = load %Cell, ptr %src
  %v = extractvalue %Cell %c, 0
  %t = extractvalue %Cell %c, 1
  call void @push(i64 %v, i64 %t)
  ret void
void:
  call void @push(i64 0, i64 0)
  ret void
}
define internal void @emit_cell() {
entry:
  %spv = load i64, ptr @sp
  %idx = sub i64 %spv, 1
  %slot = getelementptr [4096 x %Cell], ptr @stack, i64 0, i64 %idx
  %c = load %Cell, ptr %slot
  %v = extractvalue %Cell %c, 0
  %t = extractvalue %Cell %c, 1
  %isint = icmp eq i64 %t, 1
  br i1 %isint, label %print, label %done
print:
  %r = call i32 (ptr, ...) @printf(ptr @fmt, i64 %v)
  br label %done
done:
  ret void
}
`;
