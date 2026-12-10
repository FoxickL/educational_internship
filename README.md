# Кластер приложений на Node.js

## Требования

- Node.js версии 18 или новее.
- Linux на узлах кластера.
- Сетевой доступ между ВМ по IP-адресам.
- Контейнеры и дополнительные npm-пакеты не требуются.

## Как запустить

Скопировать проект на все ВМ. Запускать процессы в фоне командами `nohup` из одного терминала на каждой машине. Пример ниже: контроллер и агент работают на ВМ 1, агенты — также на ВМ 2 и ВМ 3.

### ВМ 1 — контроллер и агент

Заменить IP на актуальный адрес ВМ 1:

```bash
cd /путь/к/проекту
nohup env DEFAULT_REPLICAS=0 node src/controller.js >controller.log 2>&1 &
nohup env NODE_NAME=node-1 AGENT_PORT=8090 AGENT_ADVERTISE_HOST=192.168.1.103 CONTROLLER_URL=http://192.168.1.103:8080 node src/agent.js >agent.log 2>&1 &
```

### ВМ 2 и ВМ 3 — агенты

На ВМ 2 подставить IP этой ВМ и адрес контроллера:

```bash
cd /путь/к/проекту
nohup env NODE_NAME=node-2 AGENT_PORT=8090 AGENT_ADVERTISE_HOST=192.168.1.105 CONTROLLER_URL=http://192.168.1.103:8080 node src/agent.js >agent.log 2>&1 &
```

На ВМ 3 использовать её IP и имя `node-3`:

```bash
cd /путь/к/проекту
nohup env NODE_NAME=node-3 AGENT_PORT=8090 AGENT_ADVERTISE_HOST=192.168.1.104 CONTROLLER_URL=http://192.168.1.103:8080 node src/agent.js >agent.log 2>&1 &
```

### Проверка

После запуска агентов нужно задать число реплик, посмотреть состояние и отправить запрос полезной нагрузки:

```bash
node -e "fetch('http://192.168.1.103:8080/scale',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({replicas:3})}).then(r=>r.text()).then(console.log)"
node -e "fetch('http://192.168.1.103:8080/status').then(r=>r.text()).then(console.log)"
node -e "fetch('http://192.168.1.103:8080/app/').then(r=>r.text()).then(console.log)"
```

В командах заменить IP-адреса на актуальные. Между ВМ должны быть доступны порт контроллера `8080`, порты агентов `8090` и порты процессов нагрузки, назначаемые ОС.
