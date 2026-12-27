//! What a name set with `=` is worth, worked out the way GAS does it.
//!
//! GAS keeps an object for each name, and a line that reads the name keeps
//! the object it found. So a use never sees a value it should not:
//!
//! - `=` on a name that has a value makes a new object for the lines below.
//!   The ones above keep the old one.
//! - A name read before anything sets it has an object from there on, and the
//!   first `=` or label in the file fills it. That is why a use above every
//!   definition takes the first one.
//! - A file sees its own definitions. The playground joins a program's files,
//!   so a name the file never sets is taken from the file before it that
//!   does, or from the first one after it.
//!
//! An object is a number, another object plus a number, or an operator over
//! one or two objects plus a number. `section` says what it is so far. A
//! number is folded into the line that reads it. Everything else waits, and
//! is worked out once every label has its place: a circle, a division by a 0
//! that only came later and arithmetic on an address are found there, and
//! only for an object that something still reads.
//!
//! A plain copy does not wait. `B = C + 1` takes what `C` comes to at that
//! line, and while `C` is still an operator that is what GAS can say so far:
//! a name with no value yet counts as 0, and a place counts from the last
//! `.balign` or `.skip` above it. The values that gives are odd, and they are
//! what the program prints on the server.

use std::cell::RefCell;
use std::collections::HashMap;

use super::expr::{self, Placed, OBJECT};
use super::lexer::{Token, TokenKind};
use crate::errors::EmuError;

/// An object's section, besides the start of a real one: a number, nothing
/// yet, or an operator that waits.
const NUMBER: i64 = 0;
const NOTHING: i64 = -1;
const WAITS: i64 = -2;

/// How many objects may be worked out before the end. A program's names take
/// a few dozen; a crafted one could ask for a chain again on every line.
const MAX_EARLY_WORK: usize = 1_000_000;

type Id = usize;
/// Where a label is, for one that stands above.
type Labels<'a> = &'a dyn Fn(&str) -> Option<Place>;

fn is_place(section: i64) -> bool {
    section > 0
}

/// A stretch of a section's bytes that GAS counts from its own start: each
/// `.balign` and `.skip` begins another. Two of one `run` are a known way
/// apart while the lines are read, and a `.balign` begins a run too.
#[derive(Clone, Copy, Default)]
struct Stretch {
    start: i64,
    /// Where the file's part of the section starts.
    part: i64,
    run: usize,
}

/// A place in a section: the section's address, how far in, and the stretch.
#[derive(Clone, Copy, PartialEq)]
pub struct Place {
    pub section: i64,
    pub offset: i64,
    stretch: usize,
}

#[derive(Clone, Copy, PartialEq)]
enum What {
    Number,
    Same(Id),
    One(&'static str, Id),
    Two(&'static str, Id, Id),
}

#[derive(Clone, Copy)]
struct Object {
    section: i64,
    what: What,
    add: i64,
    /// The stretch of the last place the name was set to.
    stretch: usize,
    /// The name it belongs to, or none for a part of an expression.
    slot: Option<usize>,
    /// The line that set it.
    line: usize,
    /// The line from which GAS has a number or a place for it.
    known_from: usize,
    /// Whether a later `=` took its name.
    replaced: bool,
    /// Whether another object reads it.
    read: bool,
    /// Whether it still points at what it copied when all is done. GAS does
    /// not take such a one away from anything.
    copies: bool,
    now: i64,
    fault: Option<usize>,
    /// The operator that GAS refuses, of this object or else of one it is made
    /// of. There is none in a second name for one that nothing defines, which
    /// GAS says nothing of, and in one that is only made of itself.
    refused: Option<usize>,
    /// Whether it is not even a size: an operator between two sides that no
    /// number comes of. GAS has one for `==` and for `-x` all the same.
    no_size: bool,
    /// The value by the rules of arithmetic, with the run of a place, for a
    /// directive that needs its number at once.
    exact: Option<(Placed, usize)>,
    /// When `now` was worked out, and when `exact` was.
    stamps: [usize; 2],
    busy: bool,
}

/// A name in the file that sets it, or a label.
struct Slot {
    name: String,
    file: usize,
    current: Id,
    /// Its objects by the line that made them.
    set_at: Vec<(usize, Id)>,
}

/// Why an object has no value in the end.
#[derive(Clone, Debug)]
pub enum Fault {
    Circle(String),
    /// With a name the divisor has its value from.
    Zero(String),
    Undefined(String),
    /// An operator over the sections of its two sides, or of its only one.
    Operands(&'static str, Option<i64>, i64),
    /// A copy of a place, taken away from something in a data line.
    Copy(String),
    TooLong,
}

#[derive(Default)]
pub struct Names {
    objects: Vec<Object>,
    slots: Vec<Slot>,
    by_name: HashMap<String, Vec<usize>>,
    /// The first line of each file after the first.
    file_starts: Vec<usize>,
    /// The first is for an object that was never a place.
    stretches: Vec<Stretch>,
    /// The stretch each section is in, beside its address.
    current: Vec<(i64, usize)>,
    /// With the line each is on.
    faults: Vec<(usize, Fault)>,

    /// Numbers GAS had by a line of an object that was not one when it was
    /// set, by the line, with the object.
    early: Vec<(usize, Id, i64)>,
    /// Whether there is any such object.
    odd: bool,
    /// Changes when something an object reads does.
    stamp: usize,
    work: usize,
    /// The faults of the lines that GAS refuses as it reads them.
    refused: Vec<usize>,
    done: bool,
    line: usize,
}

impl Names {
    /// `sets` has the line and the name of every `=` of the program, in order.
    pub fn new<'a>(sets: impl Iterator<Item = (usize, &'a str)>, file_starts: &[usize]) -> Self {
        let stretches = vec![Stretch::default()];
        let mut names = Names { file_starts: file_starts.to_vec(), stretches, stamp: 1, ..Names::default() };
        for (line, name) in sets {
            let file = names.file(line);
            let last = names.by_name.get(name).and_then(|slots| slots.last());
            if last.is_none_or(|&slot| names.slots[slot].file != file) {
                names.add_slot(name, file);
            }
        }
        names
    }

    fn file(&self, line: usize) -> usize {
        self.file_starts.partition_point(|start| *start <= line)
    }

    fn add_slot(&mut self, name: &str, file: usize) -> usize {
        let slot = self.slots.len();
        let current = self.make(NOTHING, What::Number, 0);
        self.objects[current].slot = Some(slot);
        self.slots.push(Slot { name: name.to_string(), file, current, set_at: Vec::new() });
        self.by_name.entry(name.to_string()).or_default().push(slot);
        slot
    }

    fn make(&mut self, section: i64, what: What, add: i64) -> Id {
        for part in parts(what).into_iter().flatten() {
            self.objects[part].read = true;
        }
        self.objects.push(Object {
            section,
            what,
            add,
            stretch: 0,
            slot: None,
            line: self.line,
            known_from: usize::MAX,
            replaced: false,
            read: false,
            copies: false,
            now: 0,
            fault: None,
            refused: None,
            no_size: false,
            exact: None,
            stamps: [0; 2],
            busy: false,
        });
        self.objects.len() - 1
    }

    /// The slot a line of `file` reads a name from.
    fn slot(&self, name: &str, file: usize) -> Option<usize> {
        let slots = self.by_name.get(name)?;
        let own = slots.iter().rev().find(|&&slot| self.slots[slot].file <= file);
        own.or(slots.first()).copied()
    }

    /// Whether a `=` that has been read sets the name.
    pub fn sets(&self, name: &str) -> bool {
        self.by_name.get(name).is_some_and(|slots| slots.iter().any(|&slot| !self.slots[slot].set_at.is_empty()))
    }

    // -- the bytes --

    /// A file's part of a section starts at `offset`.
    pub fn start_part(&mut self, section: i64, offset: i64) {
        self.start(section, Stretch { start: offset, part: offset, run: self.stretches.len() + 1 });
    }

    /// GAS counts the bytes from `offset` on from there. `known` says whether
    /// it knows how far the ones above it are.
    pub fn start_stretch(&mut self, section: i64, offset: i64, known: bool) {
        let Stretch { part, run, .. } = self.stretch(section);
        self.start(section, Stretch { start: offset, part, run: if known { run } else { self.stretches.len() + 1 } });
    }

    fn start(&mut self, section: i64, stretch: Stretch) {
        self.current.retain(|(of, _)| *of != section);
        self.current.push((section, self.stretches.len()));
        self.stretches.push(stretch);
    }

    fn stretch(&mut self, section: i64) -> Stretch {
        let place = self.place(section, 0);
        self.stretches[place.stretch]
    }

    /// The place `offset` bytes into a section, where the walk is now.
    pub fn place(&mut self, section: i64, offset: i64) -> Place {
        let current = self.current.iter().find(|(of, _)| *of == section).map(|(_, stretch)| *stretch);
        let stretch = current.unwrap_or_else(|| {
            self.start_part(section, 0);
            self.stretches.len() - 1
        });
        Place { section, offset, stretch }
    }

    /// A label is here: fill what read it above.
    pub fn define(&mut self, name: &str, place: Place, line: usize) {
        let Some(&slot) = self.by_name.get(name).and_then(|slots| slots.first()) else { return };
        self.fill(self.slots[slot].current, place, line);
        self.stamp += 1;
    }

    fn fill(&mut self, id: Id, Place { section, offset, stretch }: Place, line: usize) {
        let add = offset - self.stretches[stretch].start;
        self.objects[id] = Object { section, add, stretch, known_from: line, stamps: [0; 2], ..self.objects[id] };
    }

    // -- reading --

    /// Read an expression as GAS reads it on `line`: a number, or an object
    /// and a number to add.
    pub fn read(&mut self, tokens: &[Token], label: Labels, here: Place, line: usize) -> Result<Placed, EmuError> {
        self.line = line;
        let mut dot = (0, 0);
        if tokens.iter().any(|token| token.kind == TokenKind::Dot) {
            let id = self.make(NOTHING, What::Number, 0);
            self.fill(id, here, line);
            dot = (0, OBJECT + id as i64);
        }
        let names = RefCell::new(self);
        let name = |name: &str| Some(names.borrow_mut().read_name(name, label));
        let apply = |op: &'static str, left: Option<Placed>, right: Placed| names.borrow_mut().apply(op, left, right);
        expr::evaluate_with(tokens, &name, Some(&apply), dot, line)
    }

    fn read_name(&mut self, name: &str, label: Labels) -> Placed {
        let slot = self.slot(name, self.file(self.line)).unwrap_or_else(|| {
            let slot = self.add_slot(name, 0);
            if let Some(place) = label(name) {
                self.fill(self.slots[slot].current, place, self.line);
            }
            slot
        });
        let id = self.slots[slot].current;
        if self.objects[id].section == NUMBER {
            return (self.value(id), 0);
        }
        (0, OBJECT + id as i64)
    }

    /// The object of a value, and whether it is only a part of an expression.
    fn object(&self, (_, base): Placed) -> Option<(Id, bool)> {
        let id = expr::is_object(base).then(|| (base - OBJECT) as usize)?;
        Some((id, self.objects[id].slot.is_none() && self.objects[id].what != What::Number))
    }

    /// One object for a value, which an operator can point at.
    fn as_object(&mut self, value: Placed) -> Id {
        match self.object(value) {
            None => self.make(NUMBER, What::Number, value.0),
            Some((id, _)) if value.0 == 0 => id,
            Some((id, false)) => self.make(WAITS, What::Same(id), value.0),
            Some((id, true)) => self.make(WAITS, self.objects[id].what, self.objects[id].add.wrapping_add(value.0)),
        }
    }

    /// An operator where one side at least is an object. Two numbers never
    /// come here.
    fn apply(&mut self, op: &'static str, left: Option<Placed>, right: Placed) -> Placed {
        let Some(left) = left else {
            let one = self.as_object(right);
            return (0, OBJECT + self.make(WAITS, What::One(op, one), 0) as i64);
        };
        let sides = (self.object(left), self.object(right));
        if let (Some((a, _)), Some((b, _))) = sides {
            let (from, by) = (self.objects[a].section, self.objects[b].section);
            if op != "-" && from != by && is_place(from) && is_place(by) {
                self.refuse_line(Fault::Operands(op, Some(from), by));
            }
        }
        let (a, b, add) = match (op, sides) {
            ("+", (_, None)) => return (left.0.wrapping_add(right.0), left.1),
            ("-", (_, None)) => return (left.0.wrapping_sub(right.0), left.1),
            ("+", (None, _)) => return (left.0.wrapping_add(right.0), right.1),
            ("-", (Some((a, false)), Some((b, false)))) => {
                let less = left.0.wrapping_sub(right.0);
                if self.known_apart(a, b) {
                    let [x, y] = [a, b].map(|id| self.value(id).wrapping_add(self.stretches[self.objects[id].stretch].start));
                    return (less.wrapping_add(x).wrapping_sub(y), 0);
                }
                (a, b, less)
            }
            ("+", (Some((a, false)), Some((b, false)))) => (a, b, left.0.wrapping_add(right.0)),
            _ => (self.as_object(left), self.as_object(right), 0),
        };
        (0, OBJECT + self.make(WAITS, What::Two(op, a, b), add) as i64)
    }

    fn refuse_line(&mut self, fault: Fault) {
        if self.refused.last().is_none_or(|&last| self.faults[last].0 != self.line) {
            self.refused.push(self.faults.len());
            self.faults.push((self.line, fault));
        }
    }

    /// Whether GAS can take one object from another while it reads the line:
    /// two places a known way apart, or an object and itself.
    fn known_apart(&self, a: Id, b: Id) -> bool {
        let [x, y] = [a, b].map(|id| (self.objects[id].section, self.stretches[self.objects[id].stretch].run));
        a == b || is_place(x.0) && x == y
    }

    // -- setting --

    /// `name = expression`, at the place `here`.
    pub fn set(&mut self, name: &str, tokens: &[Token], label: Labels, here: Place, line: usize) -> Result<(), EmuError> {
        let slot = self.slot(name, self.file(line)).expect("every name that is set has a slot");
        let mut id = self.slots[slot].current;
        let old = self.objects[id];
        if old.section != NOTHING || matches!(old.what, What::Same(_)) {
            self.objects[id].replaced = true;
            id = self.objects.len();
            self.objects.push(Object { read: false, stamps: [0; 2], known_from: usize::MAX, ..old });
            self.slots[slot].current = id;
        }
        self.slots[slot].set_at.push((line, id));
        (self.objects[id].line, self.objects[id].stamps) = (line, [0; 2]);
        let value = self.read(tokens, label, here, line)?;
        let stretch = self.objects[id].stretch;
        // The place it had still counts while nothing has closed its stretch.
        let kept = if self.current.iter().any(|(_, open)| *open == stretch) { stretch } else { 0 };
        match self.object(value) {
            None => self.put(id, NUMBER, What::Number, value.0, stretch),
            Some((part, true)) => {
                let Object { what, add, .. } = self.objects[part];
                self.put(id, WAITS, what, add.wrapping_add(value.0), kept);
            }
            Some((other, false)) => {
                let section = self.objects[other].section;
                if other == id && (section != NOTHING || self.objects[id].what != What::Number) {
                    let Object { what, add, .. } = self.objects[id];
                    self.put(id, section, what, add.wrapping_add(value.0), stretch);
                } else if section != NOTHING {
                    // The section comes first: the value may read this very name, and settle it.
                    self.put_section(id, section);
                    let copied = self.value(other).wrapping_add(value.0);
                    let stretch = match self.objects[other].stretch {
                        0 if is_place(section) => self.start_of_part(section),
                        stretch => stretch,
                    };
                    self.put(id, self.objects[id].section, What::Number, copied, stretch);
                } else {
                    self.put(id, NOTHING, What::Same(other), value.0, kept);
                    self.objects[other].read = true;
                }
            }
        }
        // Something above has read the name, or this line has.
        self.stamp += usize::from(self.objects[id].read);
        Ok(())
    }

    /// The stretch of a place that GAS counts from the start of the file's
    /// part, having no other for it.
    fn start_of_part(&mut self, section: i64) -> usize {
        let part = self.stretch(section).part;
        self.stretches.push(Stretch { start: part, part, run: 0 });
        self.stretches.len() - 1
    }

    fn put(&mut self, id: Id, section: i64, what: What, add: i64, stretch: usize) {
        self.objects[id] = Object { what, add, stretch, known_from: usize::MAX, stamps: [0; 2], ..self.objects[id] };
        self.put_section(id, section);
    }

    fn put_section(&mut self, id: Id, section: i64) {
        let line = self.line;
        let object = &mut self.objects[id];
        object.section = section;
        if section < NUMBER {
            object.known_from = usize::MAX;
        } else if object.known_from == usize::MAX {
            object.known_from = line;
            self.odd |= object.what != What::Number;
        }
    }

    // -- what an instruction reads --

    /// Keep the numbers GAS folds into an instruction from objects that were
    /// no numbers when they were set.
    pub fn read_instruction(&mut self, tokens: &[Token], line: usize) {
        if !self.odd {
            return;
        }
        for name in tokens.iter().filter_map(name_of) {
            let Some(slot) = self.slot(name, self.file(line)) else { continue };
            let id = self.slots[slot].current;
            if self.objects[id].section == NUMBER && self.objects[id].what != What::Number {
                let value = self.value(id);
                self.early.push((line, id, value));
            }
        }
    }

    /// The object a use on `line` reads, of a name that a `=` sets.
    fn object_at(&self, name: &str, line: usize) -> Option<Id> {
        let set_at = &self.slots[self.slot(name, self.file(line))?].set_at;
        let above = set_at.partition_point(|(at, _)| *at <= line);
        // Above them all it is the first.
        set_at.get(above.saturating_sub(1)).map(|(_, id)| *id)
    }

    /// What a name that a `=` sets is worth on `line`, once everything is
    /// worked out.
    pub fn at(&self, name: &str, line: usize) -> Option<Placed> {
        let id = self.object_at(name, line)?;
        let object = &self.objects[id];
        match object.what {
            // A number that is there by the line is part of it, as in `early`.
            What::Number if object.section == NUMBER && object.known_from <= line => Some((object.add, 0)),
            _ => self.early_at(id, line).map(|number| (number, 0)).or_else(|| self.placed(id)),
        }
    }

    fn early_at(&self, id: Id, line: usize) -> Option<i64> {
        let from = self.early.partition_point(|(at, ..)| *at < line);
        let here = self.early[from..].iter().take_while(|(at, ..)| *at == line);
        here.clone().find(|(_, of, _)| *of == id).map(|(.., number)| *number)
    }

    fn placed(&self, id: Id) -> Option<Placed> {
        let object = &self.objects[id];
        match object.section {
            NOTHING => None,
            section if is_place(section) => Some((section.wrapping_add(object.now), section)),
            _ => Some((object.now, 0)),
        }
    }

    /// Whether GAS has the value of a name that a `=` sets by `line`.
    pub fn known(&self, name: &str, line: usize) -> Option<bool> {
        self.object_at(name, line).map(|id| self.objects[id].known_from <= line)
    }

    /// Why a name that a line reads has no value.
    pub fn fault_at(&self, name: &str, line: usize) -> Option<&(usize, Fault)> {
        let id = self.object_at(name, line).filter(|&id| self.early_at(id, line).is_none())?;
        self.objects[id].fault.map(|fault| &self.faults[fault])
    }

    pub fn has_faults(&self) -> bool {
        !self.faults.is_empty()
    }

    /// The first value each name takes, for readers that know no lines.
    pub fn first_values(&self) -> impl Iterator<Item = (&String, i64)> {
        self.by_name.iter().filter_map(|(name, slots)| {
            // The files are in order, and so are their lines.
            let (line, _) = slots.iter().find_map(|&slot| self.slots[slot].set_at.first())?;
            Some((name, self.at(name, *line).map_or(0, |(value, _)| value)))
        })
    }

    // -- the value now --

    /// What an object comes to so far. A place counts from its stretch.
    fn value(&mut self, id: Id) -> i64 {
        self.visit(id, false);
        self.objects[id].now
    }

    /// Work out an object after what it is made of. `exact` picks which of its
    /// two values.
    fn visit(&mut self, id: Id, exact: bool) {
        let which = usize::from(exact);
        let mut in_circle = false;
        let mut path = vec![id];
        while let Some(&id) = path.last() {
            if self.objects[id].stamps[which] == self.stamp {
                path.pop();
                continue;
            }
            if !self.objects[id].busy {
                self.work += 1;
                if self.work > MAX_EARLY_WORK && !self.done {
                    self.refuse_line(Fault::TooLong);
                    path.iter().for_each(|&id| self.objects[id].busy = false);
                    return;
                }
                let object = &mut self.objects[id];
                object.busy = true;
                // The other value still holds: each has a stamp of its own.
                if exact {
                    object.exact = None;
                } else {
                    object.now = 0;
                }
                let deeper = path.len();
                for part in parts(self.objects[id].what).into_iter().rev().flatten() {
                    if self.objects[part].busy {
                        in_circle = true;
                        self.fail(id, false, |names| {
                            let on_it = path.iter().rev().filter(|&&id| names.objects[id].busy);
                            Fault::Circle(on_it.map(|&id| names.name(id)).find(|name| !name.is_empty()).unwrap_or_default())
                        });
                    } else if self.objects[part].stamps[which] != self.stamp {
                        path.push(part);
                    }
                }
                if path.len() > deeper {
                    continue;
                }
            }
            if exact {
                self.objects[id].exact = self.exact_value(id);
            } else {
                self.work_out(id);
            }
            let object = &mut self.objects[id];
            (object.busy, object.stamps[which]) = (false, self.stamp);
            path.pop();
        }
        // What a circle comes to depends on where it is entered.
        self.stamp += usize::from(in_circle && !self.done);
    }

    /// The name of an object, or none for a part of an expression.
    fn name(&self, id: Id) -> String {
        self.objects[id].slot.map_or(String::new(), |slot| self.slots[slot].name.clone())
    }

    /// The first name an object has its value from.
    fn name_in(&self, id: Id) -> String {
        let mut path = vec![id];
        while let Some(id) = path.pop() {
            if self.objects[id].slot.is_some() {
                return self.name(id);
            }
            path.extend(parts(self.objects[id].what).into_iter().rev().flatten());
        }
        String::new()
    }

    /// Only what is still wrong at the end is a fault, the first of them.
    fn fail(&mut self, id: Id, by_operator: bool, fault: impl Fn(&Self) -> Fault) {
        let Object { line, fault: had, .. } = self.objects[id];
        if self.done && (had.is_none() || by_operator) {
            let its = Some(self.faults.len());
            self.faults.push((line, fault(self)));
            let object = &mut self.objects[id];
            object.fault = had.or(its);
            object.refused = if by_operator { its } else { object.refused };
        }
    }

    /// Work one object out from its parts, which have been.
    fn work_out(&mut self, id: Id) {
        let Object { section: was, what, add, stretch, replaced, .. } = self.objects[id];
        for part in parts(what).into_iter().flatten() {
            let Object { fault, refused, .. } = self.objects[part];
            // These two take anything, a name that nothing defines too.
            let takes_all = matches!(what, What::One("!", _) | What::Two("==" | "<>", ..));
            if !(takes_all && self.is_silent(part)) {
                self.objects[id].fault = self.objects[id].fault.or(fault);
                self.objects[id].refused = self.objects[id].refused.or(refused);
            }
            self.objects[id].no_size |= !matches!(what, What::One(..) | What::Two("==" | "<>", ..)) && self.objects[part].no_size;
        }
        let [(left, from), (right, by)] = match parts(what) {
            [a, b] => [a, b].map(|part| part.map_or((0, NUMBER), |id| (self.objects[id].now, self.objects[id].section))),
        };
        let open = was < NUMBER;
        // GAS adds the start of the stretch at the end, to all but a copy.
        let Stretch { start, part, .. } = self.stretches[if self.done { stretch } else { 0 }];
        let mut start = if what == What::Number && is_place(was) { start } else { start - part };
        // One object and a number, or a sum that comes to that.
        let same = match what {
            What::Same(other) => Some((other, left, from)),
            What::Two("+", a, _) if by == NUMBER => Some((a, left.wrapping_add(right), from)),
            What::Two("+", _, b) if from == NUMBER => Some((b, left.wrapping_add(right), by)),
            What::Two("-", a, _) if by == NUMBER => Some((a, left.wrapping_sub(right), from)),
            _ => None,
        };
        let (section, value) = match (same, what) {
            (Some((other, value, of)), _) => {
                let copies = self.done && (of == NOTHING || replaced || was == WAITS && is_place(of));
                if copies {
                    start = 0;
                }
                if of == NOTHING {
                    self.fail(id, false, |names| Fault::Undefined(names.name(other)));
                }
                if self.done {
                    self.objects[id].copies = copies;
                    self.objects[id].stretch = self.objects[other].stretch;
                }
                (if of == NOTHING || copies || open { of } else { was }, value)
            }
            (_, What::One(op, one)) => {
                if op != "!" && from != NUMBER {
                    self.refuse(id, op, None, one);
                }
                // Of a place GAS takes the distance from the start of its file's part.
                let zero = if self.done && is_place(from) { self.stretches[self.objects[one].stretch].part } else { 0 };
                (if open { NUMBER } else { was }, expr::on_number(op, left.wrapping_sub(zero)))
            }
            (_, What::Two(op, a, b)) => {
                let one_section = a == b || from == by && from != NOTHING && !self.objects[a].no_size && !self.objects[b].no_size;
                let equality = matches!(op, "==" | "<>");
                let fits = from == NUMBER && by == NUMBER
                    || equality
                    || one_section && matches!(op, "-" | "<" | "<=" | ">=" | ">");
                if !fits {
                    self.refuse(id, op, Some(a), b);
                    self.objects[id].no_size |= self.done;
                }
                if matches!(op, "/" | "%") && right == 0 && by == NUMBER {
                    self.fail(id, true, |names| Fault::Zero(names.name_in(b)));
                }
                let section = match () {
                    _ if !open => was,
                    _ if fits || self.done => NUMBER,
                    _ if from == NOTHING || by == NOTHING => NOTHING,
                    _ if from == NUMBER => by,
                    _ => from,
                };
                let value = match equality {
                    true => -i64::from((op == "==") == (left == right && one_section)),
                    false => expr::on_numbers(op, left, right),
                };
                (section, value)
            }
            // A copy has the section of an operator until something reads it.
            _ => (if was == WAITS { NUMBER } else { was }, 0),
        };
        self.objects[id].now = add.wrapping_add(start).wrapping_add(value);
        self.put_section(id, section);
    }

    /// An operator over an address, or over a name nothing defines.
    fn refuse(&mut self, id: Id, op: &'static str, left: Option<Id>, right: Id) {
        self.fail(id, true, |names| {
            let section = |id: Id| names.objects[id].section;
            match left.into_iter().chain([right]).find(|&part| section(part) == NOTHING) {
                Some(part) => Fault::Undefined(names.name(part)),
                None => Fault::Operands(op, left.map(section), section(right)),
            }
        });
    }

    // -- the value a directive needs at once --

    /// The number of a value `read` gave, when everything it is made of
    /// stands above and GAS knows how far apart the places in it are.
    pub fn now(&mut self, value: Placed) -> Option<i64> {
        let Some((id, _)) = self.object(value) else { return Some(value.0) };
        self.visit(id, true);
        self.objects[id].exact.filter(|((_, section), _)| *section == 0).map(|((n, _), _)| n.wrapping_add(value.0))
    }

    fn exact_value(&self, id: Id) -> Option<(Placed, usize)> {
        let Object { section, what, add, stretch, .. } = self.objects[id];
        let part = |id: Id| self.objects[id].exact;
        let ((value, base), run) = match what {
            // A place in a section of its own: `==` can tell it from any other.
            What::Number if section == NOTHING => ((0, OBJECT + id as i64), 0),
            What::Number if is_place(section) => {
                let Stretch { start, run, .. } = self.stretches[stretch];
                ((section + start, section), run)
            }
            What::Number => ((0, 0), 0),
            What::Same(other) => part(other)?,
            // GAS has looked at this one before it had a value, and holds on to that.
            _ if section != NUMBER && section != WAITS => return None,
            What::One(op, one) => match part(one)?.0 {
                (n, 0) => ((expr::on_number(op, n), 0), 0),
                _ => return None,
            },
            What::Two(op, a, b) => {
                let ((a, x), (b, y)) = (part(a)?, part(b)?);
                let known_apart = a.1 == b.1 && x == y;
                match op {
                    "==" | "<>" => ((-i64::from((op == "==") == (known_apart && a.0 == b.0)), 0), 0),
                    "/" | "%" if b.0 == 0 => return None,
                    "+" if b.1 == 0 => ((a.0.wrapping_add(b.0), a.1), x),
                    "+" if a.1 == 0 => ((a.0.wrapping_add(b.0), b.1), y),
                    "-" if b.1 == 0 => ((a.0.wrapping_sub(b.0), a.1), x),
                    "-" | "<" | "<=" | ">=" | ">" if known_apart => ((expr::on_numbers(op, a.0, b.0), 0), 0),
                    _ if a.1 == 0 && b.1 == 0 => ((expr::on_numbers(op, a.0, b.0), 0), 0),
                    _ => return None,
                }
            }
        };
        Some(((value.wrapping_add(add), base), run))
    }

    // -- the end --

    /// Every label has its place: work out all that waited. `known` has the
    /// address of a name the program does not define itself.
    pub fn finish(&mut self, known: &dyn Fn(&str) -> Option<i64>) {
        for Slot { name, current, set_at, .. } in &self.slots {
            let object = &mut self.objects[*current];
            if set_at.is_empty() && object.section == NOTHING {
                if let Some(address) = known(name) {
                    (object.section, object.add) = (NUMBER, address);
                }
            }
        }
        // No line has a value from here on.
        (self.done, self.line) = (true, usize::MAX);
        self.stamp += 1;
        for id in 0..self.objects.len() {
            self.value(id);
        }
    }

    /// Whether it is only a second name for one that nothing defines.
    fn is_silent(&self, id: Id) -> bool {
        let Object { fault, refused, .. } = self.objects[id];
        refused.is_none() && fault.is_some_and(|fault| matches!(self.faults[fault].1, Fault::Undefined(_)))
    }

    /// The lines that set a name to something with no value, of the names as
    /// they stand in the end. An older one counts where it is read. A line
    /// after a `;` is told by these rules, whatever the order of the lines:
    /// - an operator that GAS refuses is told on its own line
    /// - when there is none left, a circle is told on each line it goes through
    /// - a second name for one that nothing defines is no mistake
    /// - the lines above that would be next, once the ones told are out, are
    ///   told too: a program can have `; i = i + 1` in hundreds of places
    pub fn faults(&self, is_tail: impl Fn(usize) -> bool) -> Vec<(usize, Fault)> {
        let mut told: Vec<_> = self.refused.iter().map(|&fault| self.faults[fault].clone()).collect();
        let mut circles = Vec::new();
        let mut read_by = None;
        for Slot { set_at, .. } in &self.slots {
            let fault_of = |&(at, id): &(usize, Id)| {
                let Object { fault, refused, .. } = self.objects[id];
                let (line, fault) = &self.faults[fault?];
                let line = match refused {
                    _ if !is_tail(at) && !is_tail(*line) => *line,
                    Some(refused) => self.faults[refused].0,
                    None if !self.is_silent(id) => *line,
                    None if is_tail(at) => return None,
                    None => at,
                };
                Some((line, fault))
            };
            // Whether it comes after a `;`, and what is wrong is a line of this very name.
            let is_own = |set: &(usize, Id)| {
                let found = |(line, _)| set_at.binary_search_by_key(&line, |(at, _)| *at).is_ok();
                is_tail(set.0) && fault_of(set).is_some_and(found)
            };
            let has_no_value = set_at.iter().all(is_own);
            for (nth, set) in set_at.iter().rev().enumerate() {
                let Some((line, fault)) = fault_of(set).filter(|_| nth == 0 || is_own(set)) else { break };
                let circle = is_tail(set.0) && self.objects[set.1].refused.is_none();
                let itself = has_no_value || circle && read_by.get_or_insert_with(|| self.on_circles())[set.1] > 0;
                let line = if itself { set.0 } else { line };
                if circle { &mut circles } else { &mut told }.push((line, fault.clone()));
            }
        }
        if !told.iter().any(|(line, _)| is_tail(*line)) {
            told.append(&mut circles);
        }
        told
    }

    /// How many objects with a fault read each one, when those that none reads
    /// are taken out again and again. What is left is made of itself.
    fn on_circles(&self) -> Vec<usize> {
        let mut read_by = vec![0; self.objects.len()];
        for object in self.objects.iter().filter(|object| object.fault.is_some()) {
            parts(object.what).into_iter().flatten().for_each(|part| read_by[part] += 1);
        }
        let is_out = |id: Id, read_by: &[usize]| self.objects[id].fault.is_some() && read_by[id] == 0;
        let mut out: Vec<Id> = (0..read_by.len()).filter(|&id| is_out(id, &read_by)).collect();
        while let Some(id) = out.pop() {
            for part in parts(self.objects[id].what).into_iter().flatten() {
                read_by[part] -= 1;
                if is_out(part, &read_by) {
                    out.push(part);
                }
            }
        }
        read_by
    }

    /// Each name that nothing defines and that another one stands for in the
    /// end, with the line that sets it so.
    pub fn undefined(&self) -> impl Iterator<Item = (&String, &usize)> {
        let set = self.slots.iter().filter(|slot| !slot.set_at.is_empty());
        let faults = set.filter_map(|slot| self.objects[slot.current].fault).chain(self.refused.iter().copied());
        faults.filter_map(|fault| match &self.faults[fault] {
            (line, Fault::Undefined(name)) => Some((name, line)),
            _ => None,
        })
    }

    /// What a value that `read` gave for `line` comes to in the end.
    pub fn at_last(&self, value: Placed, line: usize) -> Result<Placed, (usize, Fault)> {
        match self.object(value).map(|(id, _)| (id, self.objects[id].fault)) {
            Some((_, Some(fault))) => Err(self.faults[fault].clone()),
            Some((id, None)) => self.total(value).ok_or_else(|| (line, Fault::Undefined(self.name(id)))),
            None => Ok(value),
        }
    }

    fn total(&self, value: Placed) -> Option<Placed> {
        let Some((id, _)) = self.object(value) else { return Some(value) };
        self.placed(id).map(|(n, section)| (n.wrapping_add(value.0), section))
    }

    /// The same for a size. GAS works one out before it looks for mistakes:
    /// a division by zero is by 1, what goes round is 0, and an address counts
    /// from its section's start after a `-`.
    pub fn size(&self, value: Placed, line: usize) -> Result<Placed, (usize, Fault)> {
        match self.object(value) {
            Some((id, _)) if self.objects[id].no_size => self.at_last(value, line),
            _ => self.total(value).map_or_else(|| self.at_last(value, line), Ok),
        }
    }

    /// The same for a value of a data line, in the slot at `here`. GAS keeps
    /// both sides of a `-` there. It follows a copy only on the left, and
    /// leaves the distance from a label of the line's own section to the
    /// linker. With a number on the left that one is counted from the slot.
    pub fn in_data(&self, value: Placed, here: Placed, line: usize) -> Result<Placed, (usize, Fault)> {
        let part = self.object(value).filter(|(_, is_part)| *is_part).map(|(id, _)| self.objects[id]);
        let (left, right, add) = match part.map(|object| (object.what, object.add)) {
            Some((What::Two("-", a, b), add)) => (Some(a), b, add),
            Some((What::One("-", one), add)) => (None, one, add),
            _ => return self.at_last(value, line),
        };
        let of = |id: Id| self.at_last((0, OBJECT + id as i64), line);
        let (n, from) = left.map_or(Ok((0, 0)), of)?;
        let (taken, by) = of(right)?;
        if self.objects[right].copies {
            return Err((line, Fault::Copy(self.name_in(right))));
        }
        let distance = n.wrapping_sub(taken).wrapping_add(add).wrapping_add(value.0);
        match by {
            0 => Ok((distance, from)),
            _ if by == from => Ok((distance, 0)),
            _ if by == here.1 => Ok((if from == 0 { distance.wrapping_add(here.0) } else { distance }, from - by)),
            _ => Err((line, Fault::Operands("-", left.map(|_| from), by))),
        }
    }

    /// Whether the linker can finish a data line's value that lacks a name: it
    /// adds a number, and takes away a number or a place in the line's section.
    pub fn can_link(&self, value: Placed, here: Placed, line: usize) -> bool {
        let base = |id: Id| self.at_last((0, OBJECT + id as i64), line).ok().map(|(_, base)| base);
        match self.object(value).filter(|(_, is_part)| *is_part).map(|(id, _)| self.objects[id].what) {
            Some(What::Two("-", _, taken) | What::One("-", taken)) => base(taken).is_some_and(|by| by == 0 || by == here.1),
            Some(What::Two("+", a, b)) => [a, b].into_iter().any(|id| base(id) == Some(0)),
            Some(What::Two(..) | What::One(..)) => false,
            _ => true,
        }
    }
}

fn parts(what: What) -> [Option<Id>; 2] {
    match what {
        What::Number => [None, None],
        What::Same(one) | What::One(_, one) => [Some(one), None],
        What::Two(_, a, b) => [Some(a), Some(b)],
    }
}

/// The name a token of an expression is, dotted (`.L2`) or not.
pub fn name_of(token: &Token) -> Option<&str> {
    match &token.kind {
        TokenKind::Ident(name) | TokenKind::DirectiveIdent(name) => Some(name),
        _ => None,
    }
}
