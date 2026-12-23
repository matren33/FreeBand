// Horloge dans un Worker : les minuteries de la page ralentissent quand l'onglet passe en arrière-plan.
let timer = 0;
self.onmessage = ({ data }) => {
  clearInterval(timer);
  if (data > 0) timer = setInterval(() => self.postMessage(0), data);
};
