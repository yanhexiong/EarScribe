import { Check, ChevronDown } from 'lucide-react';
import {
  Children,
  isValidElement,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type ComponentPropsWithoutRef,
  type KeyboardEvent,
  type ReactNode,
  type RefObject,
} from 'react';
import { createPortal } from 'react-dom';
import './studio-select.css';

interface OptionProps {
  value: string | number;
  disabled?: boolean;
  children?: ReactNode;
}

interface OptionGroupProps {
  label: string;
  children: ReactNode;
}

export function StudioOption(_props: OptionProps) {
  return null;
}

export function StudioOptionGroup(_props: OptionGroupProps) {
  return null;
}

interface Choice {
  value: string;
  label: ReactNode;
  disabled?: boolean;
  group?: { label: string };
}

function choicesOf(children: ReactNode, group?: Choice['group']): Choice[] {
  return Children.toArray(children).flatMap((child) => {
    if (!isValidElement(child)) return [];
    if (child.type === StudioOptionGroup) {
      const { label, children } = child.props as OptionGroupProps;
      return choicesOf(children, { label });
    }
    if (child.type !== StudioOption) return [];
    const { value, disabled, children: label } = child.props as OptionProps;
    return [{ value: String(value), label: label ?? value, disabled, group }];
  });
}

function optionText(node: ReactNode): string {
  return Children.toArray(node)
    .map((part) =>
      isValidElement<{ children?: ReactNode }>(part)
        ? optionText(part.props.children)
        : String(part),
    )
    .join('')
    .trim();
}

function nextOption(index: number, choices: readonly number[], direction: number) {
  const current = choices.indexOf(index);
  if (current === -1) return (direction === 1 ? choices[0] : choices.at(-1)) ?? -1;
  return choices[(current + direction + choices.length) % choices.length];
}

function useOptionList(
  open: boolean,
  close: () => void,
  anchor: RefObject<HTMLElement | null>,
  popup: RefObject<HTMLDivElement | null>,
  activeId: string | undefined,
) {
  useLayoutEffect(() => {
    if (!open || !anchor.current || !popup.current) return;
    const control = anchor.current;
    const list = popup.current;
    const layers = typeof list.showPopover === 'function';
    if (layers) list.showPopover();

    function position() {
      const rect = control.getBoundingClientRect();
      const viewport = window.visualViewport;
      const left = viewport?.offsetLeft ?? 0;
      const top = viewport?.offsetTop ?? 0;
      const width = viewport?.width ?? innerWidth;
      const height = viewport?.height ?? innerHeight;
      const margin = 8;
      const gap = 5;
      const availableWidth = width - margin * 2;
      const listWidth = Math.min(Math.max(rect.width, 160), availableWidth);
      const below = top + height - rect.bottom - margin - gap;
      const above = rect.top - top - margin - gap;
      const naturalHeight = Math.min(list.scrollHeight + 2, 280);
      const placeAbove = below < naturalHeight && above > below;
      const maxHeight = Math.max(0, Math.min(280, placeAbove ? above : below));
      list.style.width = `${listWidth}px`;
      list.style.maxHeight = `${maxHeight}px`;
      list.style.left = `${Math.max(left + margin, Math.min(rect.left, left + width - margin - listWidth))}px`;
      list.style.top = `${placeAbove ? rect.top - gap - list.offsetHeight : rect.bottom + gap}px`;
    }

    position();
    const resize = new ResizeObserver(position);
    resize.observe(control);
    resize.observe(list);
    const visibility = new IntersectionObserver(([entry]) => {
      if (!entry.isIntersecting) close();
    });
    visibility.observe(control);
    function onScroll(event: Event) {
      if (event.target instanceof Node && list.contains(event.target)) return;
      position();
    }
    function onPointer(event: PointerEvent) {
      if (
        event.target instanceof Node &&
        !list.contains(event.target) &&
        !control.contains(event.target)
      ) {
        close();
      }
    }
    document.addEventListener('pointerdown', onPointer, true);
    window.addEventListener('scroll', onScroll, true);
    window.addEventListener('resize', position);
    window.visualViewport?.addEventListener('resize', position);
    window.visualViewport?.addEventListener('scroll', position);
    return () => {
      resize.disconnect();
      visibility.disconnect();
      document.removeEventListener('pointerdown', onPointer, true);
      window.removeEventListener('scroll', onScroll, true);
      window.removeEventListener('resize', position);
      window.visualViewport?.removeEventListener('resize', position);
      window.visualViewport?.removeEventListener('scroll', position);
      if (layers && list.matches(':popover-open')) list.hidePopover();
    };
  }, [open, close, anchor, popup]);

  useLayoutEffect(() => {
    const list = popup.current;
    const item = activeId ? document.getElementById(activeId) : null;
    if (!open || !list || !item) return;
    const bounds = list.getBoundingClientRect();
    const option = item.getBoundingClientRect();
    if (option.bottom > bounds.bottom) list.scrollTop += option.bottom - bounds.bottom;
    if (option.top < bounds.top) list.scrollTop -= bounds.top - option.top;
  }, [open, activeId, popup]);
}

interface OptionListProps {
  id: string;
  anchor: RefObject<HTMLElement | null>;
  list: RefObject<HTMLDivElement | null>;
  labelId: string;
  choices: Choice[];
  active: number;
  current: string;
  open: boolean;
  close: () => void;
  pick: (choice: Choice) => void;
  setActive: (index: number) => void;
}

function OptionList({
  id,
  anchor,
  list,
  labelId,
  choices,
  active,
  current,
  open,
  close,
  pick,
  setActive,
}: OptionListProps) {
  useOptionList(open, close, anchor, list, active < 0 ? undefined : `${id}-${active}`);
  if (!open || !anchor.current) return null;
  const groups: { group: Choice['group']; options: ReactNode[] }[] = [];
  choices.forEach((choice, index) => {
    const option = (
      <div
        id={`${id}-${index}`}
        key={index}
        role="option"
        aria-selected={choice.value === current}
        aria-disabled={choice.disabled || undefined}
        className="studio-option"
        data-active={index === active || undefined}
        data-value={choice.value}
        onPointerMove={() => !choice.disabled && setActive(index)}
        onClick={() => !choice.disabled && pick(choice)}
      >
        <span>{choice.label}</span>
        {choice.value === current ? <Check size={15} aria-hidden="true" /> : null}
      </div>
    );
    const previous = groups.at(-1);
    if (previous && previous.group === choice.group) previous.options.push(option);
    else groups.push({ group: choice.group, options: [option] });
  });
  return createPortal(
    <div
      id={id}
      className="studio-listbox"
      role="listbox"
      aria-labelledby={labelId}
      ref={list}
      popover={typeof HTMLElement.prototype.showPopover === 'function' ? 'manual' : undefined}
      onMouseDown={(event) => {
        if (event.target !== event.currentTarget) event.preventDefault();
      }}
    >
      {groups.map(({ group, options }, index) =>
        group ? (
          <div key={index} role="group" aria-label={group.label}>
            <div className="studio-listbox__group" aria-hidden="true">
              {group.label}
            </div>
            {options}
          </div>
        ) : (
          options
        ),
      )}
    </div>,
    anchor.current.closest('dialog[open]') ?? document.body,
  );
}

interface StudioSelectProps extends Omit<
  ComponentPropsWithoutRef<'button'>,
  'type' | 'value' | 'onChange' | 'onClick' | 'onKeyDown' | 'onBlur'
> {
  value: string | number;
  onValueChange: (value: string) => void;
}

export function StudioSelect({
  id,
  name,
  value,
  onValueChange,
  className,
  disabled,
  children,
  ...attributes
}: StudioSelectProps) {
  const generatedId = useId();
  const controlId = id ?? generatedId;
  const listId = `${generatedId}-listbox`;
  const button = useRef<HTMLButtonElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const [expanded, setExpanded] = useState(false);
  const [active, setActive] = useState(-1);
  const search = useRef({ query: '', time: 0 });
  const choices = choicesOf(children);
  const enabled = choices.flatMap((choice, index) => (choice.disabled ? [] : [index]));
  const current = String(value);
  const selected = choices.findIndex((choice) => choice.value === current);
  const open = expanded && !disabled && choices.length > 0;
  const close = useRef(() => setExpanded(false)).current;

  function pick(choice: Choice) {
    close();
    if (choice.value !== current) onValueChange(choice.value);
  }

  function openAt(index: number) {
    setActive(index);
    setExpanded(true);
  }

  function onKeyDown(event: KeyboardEvent<HTMLButtonElement>) {
    const { key } = event;
    const now = performance.now();
    const queryIsFresh = search.current.query && now - search.current.time < 650;
    if (key === 'Tab') {
      close();
      return;
    }
    if (key === 'Escape' && open) {
      event.preventDefault();
      event.stopPropagation();
      close();
      return;
    }
    if (['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(key)) {
      event.preventDefault();
      search.current.query = '';
      const direction = key === 'ArrowUp' || key === 'End' ? -1 : 1;
      const edge = (direction === 1 ? enabled[0] : enabled.at(-1)) ?? -1;
      if (key === 'Home' || key === 'End') openAt(edge);
      else if (open) openAt(nextOption(active, enabled, direction));
      else openAt(enabled.includes(selected) ? selected : edge);
      return;
    }
    if (key === 'Enter' || (key === ' ' && !queryIsFresh)) {
      event.preventDefault();
      search.current.query = '';
      if (open && enabled.includes(active)) pick(choices[active]);
      else if (open) close();
      else openAt(enabled.includes(selected) ? selected : (enabled[0] ?? -1));
      return;
    }
    if (key.length !== 1 || event.ctrlKey || event.altKey || event.metaKey) return;
    event.preventDefault();
    const character = key.toLocaleLowerCase();
    const previous = queryIsFresh ? search.current.query : '';
    const repeated = previous.length > 0 && [...previous].every((letter) => letter === character);
    const query = repeated ? character : previous + character;
    search.current = { query, time: now };
    const base = open ? active : selected;
    const start = Math.max(0, enabled.indexOf(base) + (previous && !repeated ? 0 : 1));
    const order = [...enabled.slice(start), ...enabled.slice(0, start)];
    const match = order.find((index) =>
      optionText(choices[index].label).toLocaleLowerCase().startsWith(query),
    );
    if (match !== undefined) openAt(match);
  }

  return (
    <>
      <button
        {...attributes}
        id={controlId}
        ref={button}
        className={className ? `studio-select ${className}` : 'studio-select'}
        type="button"
        role="combobox"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={open ? listId : undefined}
        aria-activedescendant={open && active >= 0 ? `${listId}-${active}` : undefined}
        disabled={disabled}
        value={current}
        onClick={() => {
          search.current.query = '';
          if (open) close();
          else openAt(enabled.includes(selected) ? selected : (enabled[0] ?? -1));
        }}
        onBlur={close}
        onKeyDown={onKeyDown}
      >
        <span className="studio-select__value">{choices[selected]?.label ?? current}</span>
        <ChevronDown className="studio-select__chevron" size={15} aria-hidden="true" />
      </button>
      {name ? <input type="hidden" name={name} value={current} disabled={disabled} /> : null}
      <OptionList
        id={listId}
        labelId={controlId}
        anchor={button}
        list={list}
        choices={choices}
        active={active}
        current={current}
        open={open}
        close={close}
        pick={pick}
        setActive={setActive}
      />
    </>
  );
}

interface StudioSuggestionsProps extends Omit<
  ComponentPropsWithoutRef<'input'>,
  'value' | 'type' | 'onChange'
> {
  value: string;
  suggestions: readonly string[];
  onValueChange: (value: string) => void;
}

export function StudioSuggestions({
  id,
  value,
  suggestions,
  onValueChange,
  ...attributes
}: StudioSuggestionsProps) {
  const generatedId = useId();
  const controlId = id ?? generatedId;
  const listId = `${generatedId}-listbox`;
  const input = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const [expanded, setExpanded] = useState(false);
  const [active, setActive] = useState(-1);
  const choices = suggestions
    .filter((suggestion) => suggestion.toLocaleLowerCase().includes(value.toLocaleLowerCase()))
    .map((suggestion) => ({ value: suggestion, label: suggestion }));
  const open = expanded && choices.length > 0;
  const close = useRef(() => setExpanded(false)).current;

  function pick(choice: Choice) {
    onValueChange(choice.value);
    close();
  }

  return (
    <>
      <input
        {...attributes}
        ref={input}
        id={controlId}
        type="text"
        role="combobox"
        aria-autocomplete="list"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={open ? listId : undefined}
        aria-activedescendant={open && active >= 0 ? `${listId}-${active}` : undefined}
        autoComplete="off"
        value={value}
        onClick={() => setExpanded(true)}
        onBlur={() => {
          setActive(-1);
          close();
        }}
        onChange={(event) => {
          onValueChange(event.target.value);
          setActive(-1);
          setExpanded(true);
        }}
        onKeyDown={(event) => {
          if (event.key === 'Escape' && open) {
            event.preventDefault();
            event.stopPropagation();
            close();
          }
          if (event.key === 'Enter' && open && choices[active]) {
            event.preventDefault();
            pick(choices[active]);
          }
          if (['ArrowDown', 'ArrowUp'].includes(event.key) && choices.length) {
            event.preventDefault();
            const direction = event.key === 'ArrowDown' ? 1 : -1;
            setExpanded(true);
            setActive(
              nextOption(
                open ? active : -1,
                choices.map((_, index) => index),
                direction,
              ),
            );
          }
        }}
      />
      <OptionList
        id={listId}
        labelId={controlId}
        anchor={input}
        list={list}
        choices={choices}
        active={active}
        current={value}
        open={open}
        close={close}
        pick={pick}
        setActive={setActive}
      />
    </>
  );
}
