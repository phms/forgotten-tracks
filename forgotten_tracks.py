#!/usr/bin/env python3
"""Forgotten Tracks no computador: escolhe as músicas a partir do histórico exportado do Last.fm.

Lê um ou mais arquivos JSON do Last.fm, aplica as mesmas regras do app (selection.js e period.js) e
grava um arquivo pequeno com a lista. Quem cria a playlist é o app: abra esse arquivo nele.

    python3 forgotten_tracks.py historico.json --inicio 2012-01 --fim 2015-12
    python3 forgotten_tracks.py historico.json incremental.json --quantidade 50 --recentes 2

Só usa a biblioteca padrão do Python (3.8 ou mais novo) e não acessa a internet.
Se mudar uma regra aqui, mude também em selection.js: tests/script.test.cjs compara os dois.
"""
import argparse
import json
import os
import re
import sys
import time
import unicodedata
from datetime import datetime

FORMAT = 'forgotten-tracks-list'
VERSION = 1
MAX_TRACKS = 100
MAX_RECENT = 9999
CHUNK = 1 << 20


class UserError(Exception):
    """Problema que a pessoa pode resolver: aparece como mensagem, sem o rastro do Python."""


# ---------- Leitura dos arquivos do Last.fm ----------
def json_items(path):
    """Devolve os itens da lista principal do arquivo, um por vez, sem carregar o arquivo inteiro.

    Se o arquivo for um objeto em vez de uma lista, devolve só ele.
    """
    decoder = json.JSONDecoder()
    with open(path, encoding='utf-8-sig', newline='') as f:
        buf, pos, eof = '', 0, False

        def more(size=CHUNK):
            nonlocal buf, pos, eof
            data = f.read(size)
            eof = not data
            buf, pos = buf[pos:] + data, 0

        def peek():
            """Próximo caractere que não é espaço, ou '' no fim do arquivo."""
            nonlocal pos
            while True:
                while pos < len(buf) and buf[pos] in ' \t\r\n':
                    pos += 1
                if pos < len(buf):
                    return buf[pos]
                if eof:
                    return ''
                more()

        def value():
            nonlocal pos
            size = CHUNK
            while True:
                try:
                    item, pos = decoder.raw_decode(buf, pos)
                    return item
                except json.JSONDecodeError:
                    if eof:
                        raise
                    more(size)  # o item pode continuar no próximo pedaço
                    size *= 2

        if peek() != '[':
            yield value()
            if peek():
                raise json.JSONDecodeError('Sobrou texto no fim', buf, pos)
            return
        pos += 1
        if peek() == ']':
            return
        while True:
            peek()
            yield value()
            sep = peek()
            if sep == ']':
                return
            if sep != ',':
                raise json.JSONDecodeError('Esperava , ou ]', buf, pos)
            pos += 1


def raw_tracks(node):
    """Acha as faixas nos dois formatos: página como lista de faixas, ou como objeto com "track"."""
    if isinstance(node, list):
        for item in node:
            yield from raw_tracks(item)
    elif isinstance(node, dict):
        if 'name' in node and 'artist' in node:
            yield node
        else:
            for key in ('recenttracks', 'track'):
                if key in node:
                    yield from raw_tracks(node[key])


def text(value):
    return value if isinstance(value, str) else ''


def read_scrobble(track):
    """(segundos, artista, título, mbid), ou None se não for uma escuta com data.

    A faixa "tocando agora" vem sem data e fica de fora.
    """
    date = track.get('date')
    try:
        ts = int(date['uts'])
    except (TypeError, KeyError, ValueError):
        return None
    artist = track['artist']
    if isinstance(artist, dict):
        artist = artist.get('#text') or artist.get('name')
    artist, title = text(artist), text(track['name'])
    if ts <= 0 or not artist.strip() or not title.strip():
        return None
    return ts, artist, title, text(track.get('mbid'))


def load_listens(paths):
    """Junta os arquivos sem repetir escutas (mesma data, artista e faixa), da mais nova para a mais antiga."""
    seen = set()
    shared = {}  # cada texto repetido milhares de vezes ocupa a memória uma vez só
    listens = []
    repeated = 0
    for path in paths:
        found = 0
        try:
            for item in json_items(path):
                for track in raw_tracks(item):
                    scrobble = read_scrobble(track)
                    if not scrobble:
                        continue
                    found += 1
                    ts, *texts = scrobble
                    artist, title, mbid = (shared.setdefault(x, x) for x in texts)
                    key = (ts, tidy(artist), tidy(title))
                    key = (ts, shared.setdefault(key[1], key[1]), shared.setdefault(key[2], key[2]))
                    if key in seen:
                        repeated += 1
                        continue
                    seen.add(key)
                    listens.append((ts, artist, title, mbid))
        except FileNotFoundError:
            raise UserError(f'Não encontrei o arquivo {path}.')
        except OSError as e:
            raise UserError(f'Não consegui abrir {path}: {e.strerror or e}.')
        except (json.JSONDecodeError, UnicodeDecodeError, RecursionError):
            raise UserError(f'{path} não é um JSON válido ou está incompleto. Baixe o arquivo de novo.')
        if not found:
            raise UserError(f'Nenhuma escuta com data em {path}. O arquivo é o JSON exportado do Last.fm?')
        print(f'{path}: {number(found)} escutas.')
    # A ordem decide os últimos desempates; no app a leitura também vai da mais nova para a mais antiga.
    # Dentro do mesmo segundo, a ordem por texto faz o resultado não depender da ordem dos arquivos.
    if len(paths) > 1:
        listens.sort(key=lambda l: (l[1], l[2], l[3]))
    listens.sort(key=lambda l: -l[0])
    return listens, repeated


# ---------- Mesma música, grafias diferentes (igual a selection.js) ----------
# \s do JavaScript, escrito por extenso porque o do Python inclui outros caracteres.
WS = '\t\n\x0b\x0c\r \u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000\ufeff'
S = f'[{WS}]'
DOT = '[^\n\r\u2028\u2029]'  # o . do JavaScript
SPACES = re.compile(f'{S}+')
MARKS = re.compile('[\u0300-\u036f]')
QUOTES = re.compile('[’`´]')
EDITION_WORDS = re.compile(
    r'\b(remaster(ed)?|\d{4} remaster|mono|stereo|deluxe|bonus( track)?|single version|album version|radio edit|explicit|clean)\b', re.ASCII)
BRACKETS = re.compile(rf'{S}*[(\[]([^)\]]*)[)\]]')
TAIL = re.compile(rf'{S}+-{S}+({DOT}*)\Z')
FEAT = re.compile(rf'{S}*[(\[]?\b(feat|ft|featuring)\b\.?[^)\]]*[)\]]?', re.ASCII)
# Letras e números de alfabetos não latinos, iguais a OTHER_LETTERS em selection.js.
OTHER_LETTERS = (
    '\u0370-\u0373\u0376\u0377\u037b-\u037d\u037f\u0386\u0388-\u03f5\u03f7-\u0481\u0483-\u0559\u0560-\u0588'
    '\u0591-\u05bd\u05bf\u05c1\u05c2\u05c4\u05c5\u05c7-\u05f2\u0610-\u061a\u0620-\u0669\u066e-\u06d3\u06d5-\u06ff'
    '\u0710-\u0963\u0966-\u096f\u0971-\u0e3e\u0e40-\u0e4e\u0e50-\u0e59\u0e80-\u10fa\u10fc-\u135f\u1369-\u13ff'
    '\u1401-\u166c\u166f-\u167f\u1681-\u169a\u16a0-\u16ea\u16ee-\u1cff\u1f00-\u1fbc\u1fc2-\u1fcc\u1fd0-\u1fdb\u1fe0-\u1fec\u1ff2-\u1ffc'
    '\u2c00-\u2c5f\u2c80-\u2ce4\u2ceb-\u2cf3\u2d00-\u2dff\u2e80-\u2fd5\u3005-\u3007\u3021-\u302f\u3031-\u3035\u3038-\u303c'
    '\u3041-\u309a\u309d-\u309f\u30a1-\u30fa\u30fc-\u318e\u31a0-\u31bf\u31f0-\u31ff\u3400-\u4dbf\u4e00-\ua48c\ua4d0-\ua4fd\ua500-\ua60c'
    '\ua610-\ua6ef\ua800-\uab2e\uab70-\ud7ff\uf900-\ufaff\ufb13-\ufd3d\ufd50-\ufdfb\ufe70-\ufefc\uff66-\uffdc\U00020000-\U0003ffff')
SEPARATORS = re.compile(f'[^a-z0-9{OTHER_LETTERS}]+')
THE = re.compile('^the ')


# Marca de versão ao vivo, no começo de um trecho entre parênteses ou depois de um traço (ver selection.js).
AFTER_LIVE = (
    rf'at|in|from|on(?={S}+[^{WS}])|versions?|versao|sessions?|recordings?|recorded|performance|take|video|audio|album|bootleg|bonus|show|concert|tour|broadcast|edit|'
    rf'studio|bbc|radio|mtv|acoustic|acustic[oa]|unplugged|remix|medley|em|na|nos|nas|en|au|aus|im|no(?!{S}+(?:more|longer)\b)')
LIVE_MARK = (
    rf'(?:(?:(?:\d{{4}}|recorded|acoustic|bbc|radio|official|studio){S}+)*live'
    rf"(?:{S}*\Z|{S}*[^\w{WS}'&-]|{S}+-|-{S}|{S}+'?\d|{S}+(?:{AFTER_LIVE})\b)|[^–—-]*\b(?:ao vivo|en vivo|en directo|dal vivo)\b)")
LIVE_INNER = re.compile(f'{S}*{LIVE_MARK}', re.ASCII)
LIVE_TAIL = re.compile(rf'(?:{S}+[–—-]{S}*|[–—-]{S}+)({LIVE_MARK}{DOT}*)\Z', re.ASCII)
LIVE_WORDS = re.compile(r'\b(live|ao vivo|en vivo|en directo|dal vivo)\b', re.ASCII)
OTHER_VERSION = re.compile(r'\b(acoustic|acustic[oa]|unplugged|remix|rmx|demo|instrumental|karaoke|cover|dub)\b', re.ASCII)


def without_live(match):
    # "(Live Acoustic)" perde só o "live" e fica igual a "(Acoustic)".
    return LIVE_WORDS.sub(' ', match.group(0)) if OTHER_VERSION.search(match.group(1)) else ''


def without_edition(match):
    return '' if EDITION_WORDS.search(match.group(1)) else match.group(0)


def without_edition_or_live(match):
    if EDITION_WORDS.search(match.group(1)):
        return ''
    return without_live(match) if LIVE_INNER.match(match.group(1)) else match.group(0)


def strip_edition(s):
    s = TAIL.sub(without_edition, BRACKETS.sub(without_edition_or_live, s), count=1)
    return LIVE_TAIL.sub(without_live, s, count=1)


def basic(s):
    return QUOTES.sub("'", MARKS.sub('', unicodedata.normalize('NFD', s)).lower().replace('ς', 'σ'))


def clean(s):
    main = FEAT.sub('', s)
    key = THE.sub('', SEPARATORS.sub(' ', main.replace('&', ' and '))).strip(' ')
    # Nome só com símbolos ("÷", "!!!"): fica como está, senão todos dariam a mesma chave vazia.
    return key or tidy(main) or tidy(s)


def normalize_title(title):
    b = basic(title)
    return clean(strip_edition(b)) or tidy(b)


def normalize_artist(artist):
    return clean(basic(artist))


def tidy(s):
    return SPACES.sub(' ', s).strip(' ')


def group_listens(listens):
    """Une escutas com o mesmo texto normalizado ou o mesmo mbid. Devolve o grupo de cada uma."""
    parent = []
    by_text, by_mbid, keys = {}, {}, {}

    def find(i):
        while parent[i] != i:
            parent[i] = parent[parent[i]]
            i = parent[i]
        return i

    def union(a, b):
        a, b = find(a), find(b)
        if a != b:
            parent[b] = a

    for i, (_, artist, title, mbid) in enumerate(listens):
        parent.append(i)
        key = keys.get((artist, title))
        if key is None:
            key = keys[(artist, title)] = f'{normalize_artist(artist)}|{normalize_title(title)}'
        union(by_text.setdefault(key, i), i)
        if mbid:
            union(by_mbid.setdefault(mbid, i), i)
    return [find(i) for i in range(len(listens))]


def js_length(s):
    return len(s.encode('utf-16-le', 'surrogatepass')) // 2


def select_forgotten(listens, start_ts, end_ts, limit, max_recent):
    """As músicas mais ouvidas em [start_ts, end_ts] com no máximo max_recent escutas depois de end_ts."""
    groups = group_listens(listens)
    stats = {}
    for (ts, artist, title, _), group in zip(listens, groups):
        s = stats.get(group)
        if s is None:
            s = stats[group] = {'plays': 0, 'recent': 0, 'last': 0, 'variants': {}}
        if ts > end_ts:
            s['recent'] += 1
        elif ts >= start_ts:
            s['plays'] += 1
            s['last'] = max(s['last'], ts)
            variant = (tidy(artist), tidy(title))
            s['variants'][variant] = s['variants'].get(variant, 0) + 1
    chosen = [s for s in stats.values() if s['plays'] > 0 and s['recent'] <= max_recent]
    chosen.sort(key=lambda s: (-s['plays'], -s['last']))
    tracks = []
    for s in chosen[:limit]:
        # a grafia mais usada primeiro; no empate, a mais curta
        variants = sorted(s['variants'].items(), key=lambda v: (-v[1], js_length(v[0][0]) + js_length(v[0][1])))
        variants = [{'artist': a, 'title': t, 'plays': n} for (a, t), n in variants]
        tracks.append({
            'artist': variants[0]['artist'], 'title': variants[0]['title'],
            'plays': s['plays'], 'recentPlays': s['recent'], 'lastPlayed': s['last'],
            'variants': variants,
        })
    return tracks


# ---------- Período (igual a period.js) ----------
def month_start(index):
    """Primeiro segundo do mês, no fuso do computador. index = ano * 12 + mês (de 0 a 11)."""
    return int(datetime(index // 12, index % 12 + 1, 1).timestamp())


def month_index(ts):
    d = datetime.fromtimestamp(ts)
    return d.year * 12 + d.month - 1


def parse_month(value):
    m = re.fullmatch(r'([0-9]{4})-(0[1-9]|1[0-2])', value)
    if not m or not 1971 <= int(m.group(1)) <= 2100:
        raise argparse.ArgumentTypeError(f'"{value}" não é um mês no formato AAAA-MM, como 2015-03')
    return int(m.group(1)) * 12 + int(m.group(2)) - 1


def period(start, end, oldest_ts, now_ts):
    """(início, fim) em segundos. Sem mês escolhido, usa o padrão do app: da primeira escuta até 12 meses atrás."""
    first, current = month_index(oldest_ts), month_index(now_ts)
    last = current - first
    if start is None:
        start = first
    if end is None:
        end = first + (last - 12 if last >= 13 else last // 2)
    if start > end:
        raise UserError(f'O início ({month_name(start)}) ficou depois do fim ({month_name(end)}).')
    return month_start(start), now_ts if end >= current else month_start(end + 1) - 1


def month_name(index):
    return f'{index // 12:04d}-{index % 12 + 1:02d}'


# ---------- Linha de comando ----------
def number(n):
    return f'{n:,}'.replace(',', '.')


def day(ts):
    return datetime.fromtimestamp(ts).strftime('%d/%m/%Y')


def whole_number(low, high):
    def parse(value):
        if not re.fullmatch(r'[0-9]+', value) or not low <= int(value) <= high:
            raise argparse.ArgumentTypeError(f'use um número inteiro de {low} a {high}')
        return int(value)
    return parse


def parse_args(argv):
    p = argparse.ArgumentParser(
        description='Escolhe músicas esquecidas a partir do histórico do Last.fm e grava uma lista para abrir no Forgotten Tracks.')
    p.add_argument('arquivos', nargs='+', metavar='arquivo.json', help='um ou mais JSON exportados do Last.fm')
    p.add_argument('--inicio', type=parse_month, metavar='AAAA-MM', help='primeiro mês do período (padrão: o da primeira escuta)')
    p.add_argument('--fim', type=parse_month, metavar='AAAA-MM', help='último mês do período, inteiro (padrão: 12 meses atrás)')
    p.add_argument('--quantidade', type=whole_number(1, MAX_TRACKS), default=50, metavar='N', help='músicas na playlist, de 1 a 100 (padrão: 50)')
    p.add_argument('--recentes', type=whole_number(0, MAX_RECENT), default=0, metavar='N',
                   help='quantas escutas a música pode ter depois do fim do período (padrão: 0)')
    p.add_argument('--saida', metavar='lista.json', help='arquivo a gravar (padrão: forgotten-tracks-INICIO_FIM.json na pasta atual)')
    return p.parse_args(argv)


def check_output(path, inputs):
    """Não deixa a lista apagar um histórico nem outro arquivo: só substitui uma lista feita por este script."""
    if not os.path.exists(path):
        return
    ours = False
    if os.path.isfile(path) and not any(os.path.exists(i) and os.path.samefile(path, i) for i in inputs):
        with open(path, 'rb') as f:
            ours = f'"format": "{FORMAT}"'.encode() in f.read(200)
    if not ours:
        raise UserError(f'{path} já existe e não é uma lista deste script; não vou gravar por cima. Escolha outro nome em --saida.')


def run(argv):
    args = parse_args(argv)
    if args.saida:
        check_output(args.saida, args.arquivos)
    now = int(time.time())
    listens, repeated = load_listens(args.arquivos)
    listens = [l for l in listens if l[0] <= now]
    if not listens:
        raise UserError('Todas as escutas têm data no futuro. Confira o relógio do computador.')
    newest, oldest = listens[0][0], listens[-1][0]
    print(f'Total: {number(len(listens))} escutas, de {day(oldest)} a {day(newest)}'
          + (f' (sem contar {number(repeated)} {"repetida" if repeated == 1 else "repetidas"}).' if repeated else '.'))

    start_ts, end_ts = period(args.inicio, args.fim, oldest, now)
    # O app também só olha as escutas a partir do início do período.
    tracks = select_forgotten([l for l in listens if l[0] >= start_ts], start_ts, end_ts, args.quantidade, args.recentes)
    print(f'Período: {day(start_ts)} a {day(end_ts)}. Escutas recentes permitidas: {args.recentes}.')
    if not tracks:
        raise UserError('Nenhuma música do período atende a essas condições. Mude o período ou aumente --recentes.')

    out = args.saida or f'forgotten-tracks-{month_name(month_index(start_ts))}_{month_name(month_index(end_ts))}.json'
    check_output(out, args.arquivos)
    data = {
        'format': FORMAT, 'version': VERSION, 'createdAt': now,
        'period': {'startTs': start_ts, 'endTs': end_ts},
        'options': {'limit': args.quantidade, 'maxRecent': args.recentes},
        'source': {'listens': len(listens), 'lastListen': newest},
        'tracks': tracks,
    }
    try:
        with open(out, 'w', encoding='utf-8', errors='replace') as f:
            json.dump(data, f, ensure_ascii=False, indent=1)
            f.write('\n')
    except OSError as e:
        raise UserError(f'Não consegui gravar {out}: {e.strerror or e}.')

    print()
    for i, t in enumerate(tracks, 1):
        recent = f', {t["recentPlays"]} depois' if t['recentPlays'] else ''
        print(f'{i:3}. {t["artist"]} - {t["title"]} ({t["plays"]} no período{recent}, última em {day(t["lastPlayed"])})')
    print()
    if len(tracks) < args.quantidade:
        print(f'Só {len(tracks)} atendem às condições (você pediu {args.quantidade}).')
    print(f'Lista gravada em {out}. Abra esse arquivo no Forgotten Tracks, em "Ou abra uma lista pronta".')


def main(argv=None):
    for stream in (sys.stdout, sys.stderr):
        if hasattr(stream, 'reconfigure'):
            stream.reconfigure(errors='replace')  # terminal que não mostra algum caractere não derruba o script
    try:
        run(argv)
    except UserError as e:
        print(f'Erro: {e}', file=sys.stderr)
        return 1
    except KeyboardInterrupt:
        print('Cancelado.', file=sys.stderr)
        return 130
    return 0


if __name__ == '__main__':
    sys.exit(main())
