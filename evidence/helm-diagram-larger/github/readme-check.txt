light: 2 diagrams, page background rgb(255, 255, 255)
  diagram 1 (flowchart-v2): 10 boxes, 11 line paths, 708x1507
    box fill rgb(236, 236, 255), text rgb(51, 51, 51)
    lines through boxes or titles: none
    lines over a label: diagram-L_outside_ingress_0 through label:HTTP or HTTPS; diagram-L_outside_service_0 through label:port forward; diagram-L_chorus_postgres_0 through label:port 5432; diagram-L_chorus_redis_0 through label:port 6379
    cut-off texts: none
    dashed lines drawn solid: none
    lines that hop over a line: diagram-L_secret_postgres_0
    boxes: Peoplein a browser | Agent machines | Web address(Ingress) | Serviceport 8637 | Chorusone copy | Volume for/app/data | Secretwith the passwords | PostgreSQLone copy | Redis | Databasevolume
    titles: Kubernetes cluster | Outside the cluster, not installed by the chart | Installed by the chart
    labels: HTTP or HTTPS | port forward | port 5432 | port 6379
    -> readme-1-light.png
  diagram 2 (flowchart-v2): 10 boxes, 8 line paths, 707x1704
    box fill rgb(236, 236, 255), text rgb(51, 51, 51)
    lines through boxes or titles: none
    lines over a label: diagram-L_outside_ingress_0 through label:HTTPS; diagram-L_copies_redis_0 through label:port 6379
    cut-off texts: none
    dashed lines drawn solid: none
    lines that hop over a line: none
    boxes: Peoplein a browser | Agent machines | Your own Secretwith the database address | Web address(Ingress) | Serviceport 8637 | Secretwith the passwords | Choruscopy 1 | Choruscopy 2 | Redislive updates | Your own PostgreSQLinside or outside the cluster
    titles: Kubernetes cluster | Outside the cluster, not installed by the chart | Installed by the chart | Several copies of Chorus
    labels: HTTPS | port 6379
    -> readme-2-light.png
dark: 2 diagrams, page background rgb(13, 17, 23)
  diagram 1 (flowchart-v2): 10 boxes, 11 line paths, 708x1507
    box fill rgb(31, 32, 32), text rgb(204, 204, 204)
    lines through boxes or titles: none
    lines over a label: diagram-L_outside_ingress_0 through label:HTTP or HTTPS; diagram-L_outside_service_0 through label:port forward; diagram-L_chorus_postgres_0 through label:port 5432; diagram-L_chorus_redis_0 through label:port 6379
    cut-off texts: none
    dashed lines drawn solid: none
    lines that hop over a line: diagram-L_secret_postgres_0
    boxes: Peoplein a browser | Agent machines | Web address(Ingress) | Serviceport 8637 | Chorusone copy | Volume for/app/data | Secretwith the passwords | PostgreSQLone copy | Redis | Databasevolume
    titles: Kubernetes cluster | Outside the cluster, not installed by the chart | Installed by the chart
    labels: HTTP or HTTPS | port forward | port 5432 | port 6379
    -> readme-1-dark.png
  diagram 2 (flowchart-v2): 10 boxes, 8 line paths, 707x1704
    box fill rgb(31, 32, 32), text rgb(204, 204, 204)
    lines through boxes or titles: none
    lines over a label: diagram-L_outside_ingress_0 through label:HTTPS; diagram-L_copies_redis_0 through label:port 6379
    cut-off texts: none
    dashed lines drawn solid: none
    lines that hop over a line: none
    boxes: Peoplein a browser | Agent machines | Your own Secretwith the database address | Web address(Ingress) | Serviceport 8637 | Secretwith the passwords | Choruscopy 1 | Choruscopy 2 | Redislive updates | Your own PostgreSQLinside or outside the cluster
    titles: Kubernetes cluster | Outside the cluster, not installed by the chart | Installed by the chart | Several copies of Chorus
    labels: HTTPS | port 6379
    -> readme-2-dark.png
