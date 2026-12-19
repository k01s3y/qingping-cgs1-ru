"""Graphical USB installer. No device is opened until the user presses a button."""
import datetime
from pathlib import Path
import queue
import sys
import threading
import tkinter as tk
from tkinter import filedialog, messagebox, ttk
import webbrowser

from installer import VERSION
from installer.config import CHANNELS, SOURCES, Options, SetupError, checked_feeds, location
from installer.device import ADB_URL, Device, find_adb
from installer.package import check_resources

WEATHER_URL = "https://yandex.ru/pogoda/b2b/console/smarthome"
INK = "#16293a"
MUTED = "#496172"
TEAL = "#006c68"
BG = "#f3f6f8"
FONT = "Segoe UI" if sys.platform == "win32" else "DejaVu Sans"


def configure_styles(root):
    s = ttk.Style(root)
    s.theme_use("clam")
    root.configure(background=BG)
    root.option_add("*Font", (FONT, 10))
    s.configure(".", font=(FONT, 10), background=BG, foreground=INK)
    s.configure("TNotebook", borderwidth=0, tabmargins=0)
    s.configure("TNotebook.Tab", padding=(16, 8), background=BG, foreground=MUTED)
    s.map("TNotebook.Tab", background=[("selected", "white")], foreground=[("selected", TEAL)])
    for name in ("TFrame", "TLabel", "TCheckbutton"):
        s.configure(name, background="white")
    s.map("TCheckbutton", background=[("active", "white")])
    s.configure("Page.TFrame", background=BG)
    s.configure("Title.TLabel", font=(FONT, 18, "bold"), background=BG)
    s.configure("Note.TLabel", foreground=MUTED, font=(FONT, 9))
    s.configure("Status.TLabel", background=BG, foreground=MUTED)
    s.configure("Head.TLabel", font=(FONT, 12, "bold"))
    s.configure("TButton", background="#e4ebef", borderwidth=0, padding=(11, 8))
    s.map("TButton", background=[("active", "#d4e1e9")])
    s.configure("Go.TButton", background=TEAL, foreground="white", padding=(18, 11), font=(FONT, 10, "bold"))
    s.map("Go.TButton", background=[("disabled", MUTED), ("active", "#005652")], foreground=[("disabled", "white")])
    s.configure("TEntry", padding=5, fieldbackground="white")
    s.configure("Treeview", rowheight=26, fieldbackground="white", borderwidth=0)
    s.configure("Horizontal.TProgressbar", background=TEAL, troughcolor="#dbe5e9", borderwidth=0)


class App:
    def __init__(self, root):
        self.root, self.adb = root, find_adb()
        self.requests = queue.Queue()
        self.busy = False
        self.actions = []
        self.custom, self.changed = [], False
        root.title("Qingping CGS1  ·  Установка и обновление")
        configure_styles(root)
        root.protocol("WM_DELETE_WINDOW", self.close)
        body = ttk.Frame(root, padding=(22, 16), style="Page.TFrame")
        body.pack(fill="both", expand=True)
        ttk.Label(body, text="Qingping CGS1", style="Title.TLabel").pack(anchor="w")
        ttk.Label(body, text="Русский и English    /    Яндекс Погода    /    Новости и ИБ     ·     " + VERSION,
                  style="Status.TLabel").pack(anchor="w", pady=(1, 13))
        self.tabs = ttk.Notebook(body)
        self.tabs.pack(fill="both", expand=True)
        self.weather, self.news, self.help = (ttk.Frame(self.tabs, padding=17) for _ in range(3))
        for panel, title in ((self.weather, "Яндекс Погода"), (self.news, "Ленты"), (self.help, "Подключение и откат")):
            self.tabs.add(panel, text=title)
        self.weather_panel()
        self.news_panel()
        self.help_panel()
        self.bar = ttk.Progressbar(body, mode="indeterminate")
        self.bar.pack(fill="x", pady=(15, 5))
        self.status = tk.StringVar(value="Подключите один CGS1 по USB. Можно проверить совместимость без записи." if self.adb else
                                   "ADB не найден. Откройте вкладку «Подключение и откат».")
        ttk.Label(body, textvariable=self.status, wraplength=640, style="Status.TLabel").pack(anchor="w")
        row = ttk.Frame(body, style="Page.TFrame")
        row.pack(fill="x", pady=(12, 0))
        self.action(row, "Проверить прибор", lambda: self.start("check")).pack(side="left")
        self.action(row, "Установить / обновить", self.install, "Go.TButton").pack(side="right")
        root.update_idletasks()
        root.minsize(root.winfo_reqwidth(), root.winfo_reqheight())

    def action(self, parent, label, callback, style="TButton"):
        button = ttk.Button(parent, text=label, command=callback, style=style)
        self.actions.append(button)
        return button

    def weather_panel(self):
        w = self.weather
        w.columnconfigure(0, weight=1)
        w.columnconfigure(1, weight=1)
        ttk.Label(w, text="Прогноз на 48 часов", style="Head.TLabel").grid(row=0, column=0, sticky="w")
        ttk.Button(w, text="Получить ключ Яндекса ↗", command=lambda: webbrowser.open(WEATHER_URL)).grid(
            row=0, column=1, sticky="e")
        self.fields = {}
        for name, title, i, j in (("key", "Ключ API для умного дома", 1, 0), ("city", "Город на экране", 3, 0),
                                  ("utc", "Сдвиг UTC, например +03:00", 3, 1),
                                  ("lat", "Широта  ·  от −90 до 90", 5, 0), ("lon", "Долгота  ·  от −180 до 180", 5, 1)):
            span = 2 if name == "key" else 1
            pad = (0, 7) if j == 0 and span == 1 else (7, 0) if j else (0, 0)
            ttk.Label(w, text=title).grid(row=i, column=j, columnspan=span, sticky="w", padx=pad, pady=(8, 3))
            field = ttk.Entry(w, width=29, show="•" if name == "key" else "")
            field.grid(row=i+1, column=j, columnspan=span, sticky="ew", padx=pad)
            self.fields[name] = field
        ttk.Label(w, style="Note.TLabel", wraplength=620, text=(
            "При первой настройке заполните все поля. Для установки без погоды или сохранения текущих "
            "параметров оставьте поля пустыми. Ключ хранится на приборе.")).grid(
                row=7, column=0, columnspan=2, sticky="w", pady=(12, 7))
        self.clear = tk.BooleanVar()
        ttk.Checkbutton(w, text="Удалить ключ и город с прибора", variable=self.clear).grid(row=8, column=0, sticky="w")
        self.action(w, "Взять UTC компьютера", self.use_utc).grid(row=8, column=1, sticky="e")

    def use_utc(self):
        minutes = int(datetime.datetime.now().astimezone().utcoffset().total_seconds() // 60)
        field = self.fields["utc"]
        field.delete(0, "end")
        field.insert(0, f"{'+' if minutes >= 0 else '-'}{abs(minutes)//60:02d}:{abs(minutes)%60:02d}")

    def news_panel(self):
        w = self.news
        top = ttk.Frame(w)
        top.pack(fill="x")
        ttk.Label(top, text="Источники по умолчанию", style="Head.TLabel").pack(side="left")
        self.action(top, "Загрузить с прибора", lambda: self.start("feeds")).pack(side="right")
        line = ttk.Frame(w)
        line.pack(fill="x", pady=(10, 14))
        self.enabled = {}
        for key, name in SOURCES.items():
            value = tk.BooleanVar(value=True)
            self.enabled[key] = value
            ttk.Checkbutton(line, text=name, variable=value, command=self.dirty).pack(side="left", padx=(0, 16))
        ttk.Label(w, text="Свои RSS и Atom  ·  до 8 лент").pack(anchor="w")
        self.list = ttk.Treeview(w, columns=("name", "section", "url"), show="headings", height=5, selectmode="browse")
        for key, title, size in (("name", "Название", 155), ("section", "Тема", 90), ("url", "Адрес HTTPS", 330)):
            self.list.heading(key, text=title, anchor="w")
            self.list.column(key, width=size)
        scroll = ttk.Scrollbar(w, orient="vertical", command=self.list.yview)
        self.list.configure(yscrollcommand=scroll.set)
        scroll.pack(side="right", fill="y")
        self.list.pack(fill="both", expand=True, pady=5)
        self.list.bind("<Double-1>", lambda _: self.edit(True))
        row = ttk.Frame(w)
        row.pack(fill="x")
        for label, fn in (("Добавить", self.edit), ("Изменить", lambda: self.edit(True)),
                          ("Убрать", self.remove), ("По умолчанию", self.defaults)):
            self.action(row, label, fn).pack(side="left", padx=(0, 6))
        self.hint = ttk.Label(w, style="Note.TLabel", wraplength=590)
        self.hint.pack(anchor="w", pady=(6, 0))
        self.refresh()

    def dirty(self):
        self.changed = True
        self.hint.configure(text="При установке этот список заменит источники на приборе.")

    def refresh(self):
        self.list.delete(*self.list.get_children())
        for i, f in enumerate(self.custom):
            self.list.insert("", "end", iid=str(i), values=(f["name"], CHANNELS[f["channel"]], f["url"]))
        self.hint.configure(text="При обновлении ленты сохранятся. Чтобы изменить текущий список, сначала загрузите его с прибора.")
        if self.changed:
            self.dirty()

    def set_feeds(self, feeds):
        for key, state in self.enabled.items():
            state.set(key in feeds["defaults"])
        self.changed = False
        self.custom = feeds["feeds"]
        self.refresh()

    def defaults(self):
        self.set_feeds(checked_feeds({}))
        self.dirty()

    def sources(self, extra=None):
        return checked_feeds(dict(defaults=[k for k, v in self.enabled.items() if v.get()],
                                  feeds=self.custom if extra is None else extra))

    def remove(self):
        if self.list.selection():
            self.custom.pop(int(self.list.selection()[0]))
            self.dirty()
            self.refresh()

    def edit(self, existing=False):
        if self.busy or (existing and not self.list.selection()):
            return
        idx = int(self.list.selection()[0]) if existing else len(self.custom)
        current = self.custom[idx] if existing else {"name": "", "url": "", "channel": "general"}
        dialog = tk.Toplevel(self.root)
        dialog.title("Настройка ленты")
        dialog.transient(self.root)
        frame = ttk.Frame(dialog, padding=16)
        frame.pack(fill="both", expand=True)
        entries = {}
        for name, text in (("name", "Название"), ("url", "Публичная ссылка на RSS или Atom без пароля и токена")):
            ttk.Label(frame, text=text).pack(anchor="w", pady=(2, 4))
            entry = ttk.Entry(frame, width=54)
            entry.pack(fill="x", pady=(0, 10))
            entry.insert(0, current[name])
            entries[name] = entry
        category = ttk.Combobox(frame, values=list(CHANNELS.values()), state="readonly")
        category.set(CHANNELS[current["channel"]])
        category.pack(fill="x")
        def save():
            items = self.custom[:]
            items[idx:idx+1] = [dict(name=entries["name"].get().strip(), url=entries["url"].get().strip(),
                                     channel=list(CHANNELS)[category.current()])]
            try:
                self.custom = self.sources(items)["feeds"]
            except SetupError as error:
                messagebox.showwarning("Проверьте ленту", str(error), parent=dialog)
                return
            self.dirty()
            self.refresh()
            dialog.destroy()
        ttk.Button(frame, text="Сохранить", command=save, style="Go.TButton").pack(anchor="e", pady=(12, 0))
        dialog.grab_set()
        entries["name"].focus_set()

    def help_panel(self):
        w = self.help
        ttk.Label(w, text="Подключение по USB", style="Head.TLabel").pack(anchor="w")
        for line in ("1. На CGS1 откройте Settings → About. Семь раз нажмите на название прибора.",
                     "2. Включите Enable debug mode и Adbd Debugging. Подключите USB-кабель с передачей данных.",
                     "3. Если ADB отсутствует, скачайте и распакуйте Platform Tools. Выберите файл adb или adb.exe."):
            ttk.Label(w, text=line, wraplength=600).pack(anchor="w", pady=(6, 0))
        row = ttk.Frame(w)
        row.pack(fill="x", pady=12)
        ttk.Button(row, text="Platform Tools ↗", command=lambda: webbrowser.open(ADB_URL)).pack(side="left")
        self.action(row, "Выбрать ADB…", self.choose_adb).pack(side="left", padx=8)
        ttk.Separator(w).pack(fill="x", pady=5)
        ttk.Label(w, text="Возврат к штатному интерфейсу", style="Head.TLabel").pack(anchor="w", pady=5)
        ttk.Label(w, text="Копия оригинала остаётся на CGS1. При восстановлении удалятся ключ, город, "
                  "ленты и архив новостей этой установки. Прибор перезагрузится.", wraplength=590).pack(anchor="w")
        self.action(w, "Восстановить оригинал", self.restore).pack(anchor="w", pady=10)

    def choose_adb(self):
        path = filedialog.askopenfilename(title="Выберите adb.exe или adb")
        if path and Path(path).name.lower() in ("adb", "adb.exe"):
            self.adb = path
            self.status.set("Путь к ADB задан на время работы программы.")

    def options(self):
        raw = {name: box.get().strip() for name, box in self.fields.items()}
        key = raw.pop("key")
        place = location(raw["city"], raw["lat"], raw["lon"], raw["utc"]) if any(raw.values()) else None
        opts = Options(key, place, self.sources() if self.changed else None, self.clear.get())
        opts.files()
        return opts

    def install(self):
        try:
            opts = self.options()
        except SetupError as error:
            messagebox.showwarning("Проверьте поля", str(error))
            return
        if opts.clear_weather and not messagebox.askyesno("Погода", "Удалить ключ и город с прибора?"):
            return
        self.start("install", opts)

    def restore(self):
        if messagebox.askyesno("Возврат к оригиналу", "Восстановить штатное приложение и удалить настройки "
                               "погоды и новостей этой установки?", default="no"):
            self.start("restore")

    def start(self, task, options=None):
        if self.busy:
            return
        self.busy = True
        self.status.set("Подключаюсь к прибору…")
        self.bar.start(14)
        for action in self.actions:
            action.configure(state="disabled")
        for box in self.fields.values():
            box.configure(state="disabled")
        for child in self.news.winfo_children() + self.weather.winfo_children():
            for item in [child, *child.winfo_children()]:
                if isinstance(item, ttk.Checkbutton):
                    item.state(["disabled"])
        def log(text):
            self.requests.put(("progress", text))
        def worker():
            try:
                device = Device(self.adb)
                if task == "check":
                    info = device.inspect()
                    status = "Модификация" if info.modified else "Штатное приложение"
                    status += ". Пробная сборка прошла" if info.variant else ". Эталон 4.1.8_0287"
                    key = "есть" if info.has_key else "нет"
                    result = f"{status}. Свободно {info.free_kb // 1024} МиБ. Ключ погоды — {key}."
                elif task == "feeds":
                    result = device.feeds()
                else:
                    device.apply(options, log)
                    result = ("Оригинал восстановлен. Данные модификации удалены." if task == "restore" else
                              "Готово. Интерфейс и обе службы запущены. Проверьте экран CGS1.")
                self.requests.put((task, result))
            except SetupError as error:
                self.requests.put(("error", str(error)))
            except Exception:
                self.requests.put(("error", "Операция прервана. Проверьте файлы установщика и подключение по USB."))
        threading.Thread(target=worker, daemon=True).start()
        self.root.after(100, self.poll)

    def poll(self):
        try:
            while True:
                task, result = self.requests.get_nowait()
                if task == "progress":
                    self.status.set(result)
                    continue
                break
        except queue.Empty:
            self.root.after(100, self.poll)
            return
        self.busy = False
        self.bar.stop()
        for action in [*self.actions, *self.fields.values()]:
            action.configure(state="normal")
        for child in self.news.winfo_children() + self.weather.winfo_children():
            for item in [child, *child.winfo_children()]:
                if isinstance(item, ttk.Checkbutton):
                    item.state(["!disabled"])
        if task == "error":
            self.status.set("Операция не подтверждена.")
            messagebox.showerror("CGS1", result)
        elif task == "feeds":
            self.set_feeds(result)
            self.status.set("Список источников загружен с CGS1.")
        else:
            if task in ("install", "restore"):
                for box in self.fields.values():
                    box.delete(0, "end")
                self.clear.set(False)
                self.changed = False
                if task == "restore":
                    self.set_feeds(checked_feeds({}))
                self.refresh()
            self.status.set(result)

    def close(self):
        if self.busy:
            messagebox.showinfo("CGS1", "Дождитесь завершения операции перед выходом.")
        else:
            self.root.destroy()


def main():
    if "--self-test" in sys.argv:
        check_resources()
        return
    root = tk.Tk()
    App(root)
    root.mainloop()


if __name__ == "__main__":
    main()
