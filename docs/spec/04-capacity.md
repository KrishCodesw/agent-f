## 4 Capacity

| Item | Value | Basis |
| --- | --- | --- |
| Registered agents | 50 | NFR-05 |
| Agents that work at the same time | 20 | Design assumption |
| Operators | 5 | NFR-05 |
| Events per working agent at peak | 8 per second | Text chunks join every 250 ms (4 per second) plus tool events |
| Peak total event rate | 160 per second | 20 x 8. The design limit is 200 per second. |
| Average event rate | 30 per second | 20 percent duty cycle |
| Events per day | 2.6 million | 30 x 86,400 |
| Average event size in the database | 500 bytes | Measured from the event schema |
| Event data per day | 1.3 GB | 2.6 million x 500 bytes |
| Event retention | 14 days | FR-13 |
| Event storage with indexes | 36 GB | 1.3 GB x 14 x 2 |
| Dashboard fan-out at peak | 1,000 messages per second | 5 operators x 200 events |
| Open WebSocket connections | About 110 | 5 dashboards, 50 connectors, 50 MCP sessions, 5 voice |
| Server size | 4 vCPU, 16 GB RAM, 200 GB SSD | One host for all services |

One PostgreSQL instance handles this load. The hub writes events in batches of up to 100 rows. A message bus is not necessary at this load.

